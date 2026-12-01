import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { listDocumentSnapshots } from "./document-vault.ts";

/**
 * 保护库保留与回收（T2.3 / D19，2026-11-10）。
 *
 * 三条硬规则：
 * 1) **永不删最新 N 个快照**（默认 20）；
 * 2) 只删"没有任何保留快照引用"的对象；
 * 3) 默认 dry-run，必须显式 `--yes` 才真删。
 */

export interface GcPlan {
  total: number;
  keep: number;
  deleteSnapshots: string[];
  deleteObjects: string[];
  bytesFreed: number;
  dryRun: boolean;
}

async function sizeOf(path: string): Promise<number> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

function directoryOf(vaultRoot: string, projectId: string, projectKey: string): string {
  return join(vaultRoot, `${projectId}-${projectKey.slice(0, 16)}`);
}

export async function planGc(
  vaultRoot: string, projectRoot: string, projectId: string, options: { keep?: number } = {},
): Promise<GcPlan> {
  const keep = Math.max(1, Math.min(1000, options.keep ?? 20));
  const snapshots = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  if (snapshots.length === 0) {
    return { total: 0, keep, deleteSnapshots: [], deleteObjects: [], bytesFreed: 0, dryRun: true };
  }
  const projectKey = snapshots[0]!.projectKey;
  const directory = directoryOf(vaultRoot, projectId, projectKey);
  const kept = snapshots.slice(0, keep);
  const doomed = snapshots.slice(keep);

  const referenced = new Set<string>();
  for (const snapshot of kept) for (const file of snapshot.files) referenced.add(file.sha256);

  let bytesFreed = 0;
  for (const snapshot of doomed) {
    bytesFreed += await sizeOf(join(directory, "snapshots", `${snapshot.snapshotId}.json`));
    bytesFreed += await sizeOf(join(directory, "snapshots", `${snapshot.snapshotId}.sha256`));
  }

  const objectsDir = join(directory, "objects");
  let allObjects: string[] = [];
  try {
    allObjects = await readdir(objectsDir);
  } catch {
    allObjects = [];
  }
  const deleteObjects: string[] = [];
  for (const name of allObjects) {
    if (referenced.has(name)) continue;
    deleteObjects.push(name);
    bytesFreed += await sizeOf(join(objectsDir, name));
  }

  return {
    total: snapshots.length,
    keep,
    deleteSnapshots: doomed.map(snapshot => snapshot.snapshotId),
    deleteObjects,
    bytesFreed,
    dryRun: true,
  };
}

export interface GcResult extends GcPlan {
  applied: boolean;
  deletedSnapshots: number;
  deletedObjects: number;
}

export async function applyGc(
  vaultRoot: string, projectRoot: string, projectId: string,
  options: { keep?: number; yes?: boolean } = {},
): Promise<GcResult> {
  const plan = await planGc(vaultRoot, projectRoot, projectId, { keep: options.keep });
  if (plan.total === 0) {
    return { ...plan, applied: false, deletedSnapshots: 0, deletedObjects: 0 };
  }
  if (options.yes !== true) {
    return { ...plan, applied: false, deletedSnapshots: 0, deletedObjects: 0 };
  }

  const snapshots = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  const directory = directoryOf(vaultRoot, projectId, snapshots[0]!.projectKey);
  let deletedSnapshots = 0;
  let deletedObjects = 0;
  for (const id of plan.deleteSnapshots) {
    for (const suffix of [".json", ".sha256"]) {
      try {
        await unlink(join(directory, "snapshots", `${id}${suffix}`));
        if (suffix === ".json") deletedSnapshots += 1;
      } catch {
        // 已被删除/不存在：不视为失败
      }
    }
  }
  for (const name of plan.deleteObjects) {
    try {
      await unlink(join(directory, "objects", name));
      deletedObjects += 1;
    } catch {
      // 同上
    }
  }
  return { ...plan, applied: true, deletedSnapshots, deletedObjects };
}
