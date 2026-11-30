import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  listDocumentSnapshots, restoreDocumentCopy, snapshotDocuments, type DocumentSnapshot,
} from "./document-vault.ts";

/**
 * 记忆增量：自动快照 + 可回滚（T2.3 / D16，2026-11-10）。
 *
 * 只补 `document-vault` 缺的两格，不改它的既有语义：
 * 1) **自动快照**：内容没变就不新增（否则每次 run 都会堆一份快照）；
 * 2) **回滚**：默认仍只导出副本；`--apply` 才写回，且必须先过三道校验。
 *
 * 三道校验（缺一不写）：
 * - 文件在"上一个快照"里有记录（新增文件不自动删除）；
 * - 磁盘当前内容 == 最新快照记录的哈希（快照后被改过 → 拒绝，防覆盖未保存的编辑）；
 * - 写回前再校验一次（防 TOCTOU）。
 */

const sha256 = (data: Uint8Array | string): string =>
  createHash("sha256").update(data).digest("hex");

async function insideDocument(projectRoot: string, name: string): Promise<string> {
  const base = await realpath(projectRoot);
  const candidate = resolve(base, name);
  const lexical = relative(base, candidate);
  if (!lexical || lexical === ".." || lexical.startsWith(`..${sep}`) || isAbsolute(lexical)) {
    throw new Error("VAULT_UNSAFE_PATH");
  }
  // 叶子可能已被删除：只对父目录做 realpath，再拼回文件名。
  const parentDir = await realpath(dirname(candidate));
  const real = join(parentDir, basename(candidate));
  const rel = relative(base, real);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("VAULT_UNSAFE_PATH");
  }
  return real;
}

async function digestOrNull(projectRoot: string, name: string): Promise<string | null> {
  try {
    const path = await insideDocument(projectRoot, name);
    return sha256(await readFile(path));
  } catch {
    return null;
  }
}

export interface AutoSnapshotResult {
  created: boolean;
  snapshotId: string | null;
  changed: string[];
  missing: string[];
}

/** 自动快照：只在内容相对"最新快照"有变化时新增。 */
export async function snapshotIfChanged(
  vaultRoot: string, projectRoot: string, projectId: string, names: readonly string[],
): Promise<AutoSnapshotResult> {
  const snapshots = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  const newest = snapshots[0] ?? null;
  const current = new Map<string, string | null>();
  for (const name of names) current.set(name, await digestOrNull(projectRoot, name));

  const missing = [...current].filter(([, digest]) => digest === null).map(([name]) => name);
  const existing = [...current].filter(([, digest]) => digest !== null) as [string, string][];
  if (existing.length === 0) {
    return { created: false, snapshotId: newest?.snapshotId ?? null, changed: [], missing };
  }

  const changed = existing
    .filter(([name, digest]) => newest?.files.find(file => file.path === name)?.sha256 !== digest)
    .map(([name]) => name);
  if (changed.length === 0) {
    return { created: false, snapshotId: newest?.snapshotId ?? null, changed: [], missing };
  }

  const snapshot = await snapshotDocuments(vaultRoot, projectRoot, projectId, existing.map(([name]) => name));
  return { created: true, snapshotId: snapshot.snapshotId, changed, missing };
}

export interface UndoRefusal {
  path: string;
  reason:
    | "ADDED_SINCE_PARENT"
    | "NOT_IN_SNAPSHOTS"
    | "CHANGED_SINCE_SNAPSHOT"
    | "CHANGED_DURING_UNDO"
    | "ALREADY_AT_LATEST";
}

export interface UndoResult {
  mode: "copy" | "apply";
  to: "latest" | "parent";
  from: string;
  to_: string;
  restored: string[];
  refused: UndoRefusal[];
  exported: unknown | null;
  /** 被丢弃的磁盘内容哈希（仅 --to latest 且确有覆盖时），便于事后追查。 */
  discarded: { path: string; sha256: string }[];
}

/**
 * 回滚：`--to parent`（默认，撤销上次确认的改动）或 `--to latest`（误删/覆盖后回到最后快照）。
 *
 * 两种语义必须分开：文件被删后，"最后一次快照"才是要恢复的内容；
 * 而"回到上一个版本"是撤销一次已确认的改动。混成一个动作会 restore 错版本。
 */
export async function undoLast(
  vaultRoot: string, projectRoot: string, projectId: string, names: readonly string[],
  options: { apply?: boolean; to?: "latest" | "parent" } = {},
): Promise<UndoResult> {
  const targetKind = options.to ?? "parent";
  const snapshots: DocumentSnapshot[] = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  const newest = snapshots[0] ?? null;
  if (newest === null) throw new Error("MEMORY_NO_SNAPSHOT");
  const parent = newest.parentId === null
    ? null
    : snapshots.find(snapshot => snapshot.snapshotId === newest.parentId) ?? null;
  if (targetKind === "parent" && parent === null) throw new Error("MEMORY_NO_PARENT");
  const source = targetKind === "latest" ? newest : parent!;

  const restored: string[] = [];
  const refused: UndoRefusal[] = [];
  const discarded: { path: string; sha256: string }[] = [];
  const plan: { name: string; digest: string; disk: string | null }[] = [];

  for (const name of names) {
    const want = source.files.find(file => file.path === name) ?? null;
    if (want === null) {
      refused.push({ path: name, reason: targetKind === "parent" ? "ADDED_SINCE_PARENT" : "NOT_IN_SNAPSHOTS" });
      continue;
    }
    const disk = await digestOrNull(projectRoot, name);
    if (targetKind === "latest") {
      if (disk === want.sha256) {
        refused.push({ path: name, reason: "ALREADY_AT_LATEST" });
        continue;
      }
      plan.push({ name, digest: want.sha256, disk });
      continue;
    }
    // parent 语义：只有当前内容仍等于最新快照，才允许退回上一个版本。
    const now = newest.files.find(file => file.path === name) ?? null;
    if (now === null) {
      refused.push({ path: name, reason: "NOT_IN_SNAPSHOTS" });
      continue;
    }
    if (disk !== now.sha256) {
      refused.push({ path: name, reason: "CHANGED_SINCE_SNAPSHOT" });
      continue;
    }
    plan.push({ name, digest: want.sha256, disk });
  }

  if (options.apply !== true) {
    const exported = await restoreDocumentCopy(vaultRoot, projectRoot, projectId, source.snapshotId);
    return {
      mode: "copy", to: targetKind, from: newest.snapshotId, to_: source.snapshotId,
      restored: plan.map(item => item.name), refused, exported, discarded,
    };
  }

  for (const item of plan) {
    const path = await insideDocument(projectRoot, item.name);
    // 写前二次校验：读完之后又被改动就放弃，避免覆盖未保存内容。
    const current = await digestOrNull(projectRoot, item.name);
    if (current !== item.disk) {
      refused.push({ path: item.name, reason: "CHANGED_DURING_UNDO" });
      continue;
    }
    const data = await readVaultObject(vaultRoot, projectRoot, projectId, item.digest);
    if (data === null) {
      refused.push({ path: item.name, reason: "NOT_IN_SNAPSHOTS" });
      continue;
    }
    await writeFile(path, data);
    restored.push(item.name);
    if (item.disk !== null) discarded.push({ path: item.name, sha256: item.disk });
  }

  return {
    mode: "apply", to: targetKind, from: newest.snapshotId, to_: source.snapshotId,
    restored, refused, exported: null, discarded,
  };
}

/** 从保护库对象里取原始字节；找不到返回 null（不猜）。 */
async function readVaultObject(
  vaultRoot: string, projectRoot: string, projectId: string, digest: string,
): Promise<Buffer | null> {
  const snapshots = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  const projectKey = snapshots[0]?.projectKey ?? null;
  if (projectKey === null) return null;
  // 目录名由 document-vault 生成：`<projectId>-<projectKey 前 16 位>`；不自己重算 key。
  const object = join(vaultRoot, `${projectId}-${projectKey.slice(0, 16)}`, "objects", digest);
  try {
    const info = await stat(object);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const data = await readFile(object);
    return sha256(data) === digest ? data : null;
  } catch {
    return null;
  }
}

/** 供调用方（run/check 收尾）用的批量入口：失败不抛，返回结构化结果。 */
export async function autoSnapshotSafe(
  vaultRoot: string, projectRoot: string, projectId: string, names: readonly string[],
): Promise<{ ok: true; result: AutoSnapshotResult } | { ok: false; error: string }> {
  try {
    return { ok: true, result: await snapshotIfChanged(vaultRoot, projectRoot, projectId, names) };
  } catch (error) {
    return { ok: false, error: String((error as Error).message).split(" ")[0] ?? "MEMORY_SNAPSHOT_FAILED" };
  }
}
