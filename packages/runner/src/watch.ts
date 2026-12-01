import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runsRoot } from "./paths.ts";
import { listDocumentSnapshots, snapshotDocuments } from "./document-vault.ts";

/**
 * 误删/覆盖提醒（T2.3 / D18，2026-11-10）。
 *
 * 性质：**只读 + 只提醒**。发现文件相对"最近一次快照"被删除或改动时，
 * 在轮询周期内报出来，并给出「怎么恢复」的命令；**绝不自动恢复**。
 *
 * 为什么基线取快照而不是启动瞬间：启动瞬间做基线会把"已经丢了"当成正常状态，
 * 而快照是"人确认过的版本"，与它比才有意义。
 */

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

export type WatchKind = "deleted" | "modified" | "created";

export interface WatchEvent {
  at: string;
  path: string;
  kind: WatchKind;
  /** 与基线相比的哈希变化；created/deleted 一侧为 null。 */
  before: string | null;
  after: string | null;
}

async function inside(projectRoot: string, name: string): Promise<string | null> {
  try {
    const base = await realpath(projectRoot);
    const candidate = resolve(base, name);
    const lexical = relative(base, candidate);
    if (!lexical || lexical === ".." || lexical.startsWith(`..${sep}`) || isAbsolute(lexical)) return null;
    const real = await realpath(candidate);
    const rel = relative(base, real);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    return real;
  } catch {
    return null;
  }
}

async function digestOrNull(projectRoot: string, name: string): Promise<string | null> {
  const path = await inside(projectRoot, name);
  if (path === null) return null;
  try {
    return sha256(await readFile(path));
  } catch {
    return null;
  }
}

/** 单次对比：基线哈希表 vs 当前磁盘。 */
export async function detectChanges(
  projectRoot: string, files: readonly string[], baseline: ReadonlyMap<string, string | null>,
): Promise<WatchEvent[]> {
  const at = new Date().toISOString();
  const events: WatchEvent[] = [];
  for (const name of files) {
    const before = baseline.get(name) ?? null;
    const after = await digestOrNull(projectRoot, name);
    if (before === after) continue;
    if (before !== null && after === null) events.push({ at, path: name, kind: "deleted", before, after });
    else if (before === null && after !== null) events.push({ at, path: name, kind: "created", before, after });
    else events.push({ at, path: name, kind: "modified", before, after });
  }
  return events;
}

export interface WatchOptions {
  seconds?: number;
  intervalMs?: number;
  once?: boolean;
  /** 同一 (path,kind) 的去重窗口，默认 5s。 */
  debounceMs?: number;
}

export interface WatchResult {
  directory: string;
  events: WatchEvent[];
  baseline: "snapshot" | "created-now" | "empty";
  polls: number;
  elapsedMs: number;
}

export async function runWatch(
  vaultRoot: string, projectRoot: string, projectId: string, files: readonly string[],
  options: WatchOptions = {}, root?: string, runsDir?: string,
): Promise<WatchResult> {
  if (files.length === 0) throw new Error("VAULT_FILES_REQUIRED");
  const seconds = options.seconds ?? 30;
  if (!(seconds > 0) || seconds > 3600) throw new Error("WATCH_DURATION_INVALID");
  const intervalMs = Math.max(100, options.intervalMs ?? 1000);
  const debounceMs = Math.max(0, options.debounceMs ?? 5000);
  const startedAt = Date.now();

  const snapshots = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  let baselineSource: WatchResult["baseline"];
  let baseline: Map<string, string | null>;
  if (snapshots[0]) {
    baseline = new Map(snapshots[0].files.map(file => [file.path, file.sha256]));
    baselineSource = "snapshot";
  } else {
    const existing: string[] = [];
    for (const name of files) if (await digestOrNull(projectRoot, name) !== null) existing.push(name);
    if (existing.length === 0) {
      baseline = new Map(files.map(name => [name, null]));
      baselineSource = "empty";
    } else {
      const snapshot = await snapshotDocuments(vaultRoot, projectRoot, projectId, existing);
      baseline = new Map(snapshot.files.map(file => [file.path, file.sha256]));
      baselineSource = "created-now";
    }
  }

  const events: WatchEvent[] = [];
  const seen = new Map<string, number>();
  let polls = 0;
  while (Date.now() - startedAt < seconds * 1000) {
    polls += 1;
    const detected = await detectChanges(projectRoot, files, baseline);
    for (const event of detected) {
      const key = `${event.path}:${event.kind}`;
      const last = seen.get(key);
      const timestamp = Date.now();
      if (last !== undefined && timestamp - last < debounceMs) continue;
      seen.set(key, timestamp);
      events.push(event);
      // 只提醒，不改文件；给出可执行的恢复命令，不替用户执行。
      console.log(`[watch] ${event.kind.toUpperCase()} ${event.path} @ ${event.at}`
        + (event.kind === "deleted" ? " —— 恢复：memory-undo --files " + event.path : ""));
    }
    if (options.once && events.length > 0) break;
    // 事件之后更新基线，避免同一改动被反复播报。
    for (const event of detected) baseline.set(event.path, event.after);
    await new Promise(resolvePromise => setTimeout(resolvePromise, intervalMs));
  }

  const directory = root
    ? join(runsRoot(root, runsDir), `watch-${Date.now()}`)
    : "";
  if (directory !== "") {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "watch.json"), JSON.stringify({
      projectId, projectRoot, seconds, intervalMs, debounceMs,
      baseline: baselineSource, polls, events,
    }, null, 2));
    await writeFile(join(directory, "report.md"), [
      "# Memory watch",
      "",
      `- 项目：${projectRoot}`,
      `- 监视：${files.join(", ")}`,
      `- 基线：${baselineSource}（快照为准，不用启动瞬间）`,
      `- 轮询：${polls} 次 / ${Date.now() - startedAt}ms`,
      `- 事件：**${events.length}**`,
      "",
      ...(events.length > 0
        ? events.map(event => `- ${event.kind} \`${event.path}\` @ ${event.at}`)
        : ["未发现删除或覆盖。"]),
      "",
      "## 口径",
      "",
      "- 只读 + 只提醒：**不自动恢复、不改项目文件**。",
      "- 恢复用 `memory-undo`（默认导出副本；确认后再 `--apply`）。",
      "- 未快照过的文件不在监视基线里：created 事件只对「快照里有记录、磁盘没了」之后的再出现有意义。",
    ].join("\n"));
  }

  return { directory, events, baseline: baselineSource, polls, elapsedMs: Date.now() - startedAt };
}
