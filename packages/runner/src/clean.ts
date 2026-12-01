import { lstat, readdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { assertInside, runsRoot } from "./paths.ts";

export interface CleanCandidate {
  name: string;
  path: string;
  mtimeMs: number;
  bytes: number;
}

export interface CleanOptions {
  runsDir?: string;
  /** 早于多少天算候选，默认 7。 */
  days?: number;
  /** 永远保留最新的 N 个目录，默认 5。 */
  keep?: number;
  /** 默认 false = 只预览（dry-run）。 */
  yes?: boolean;
  /** 默认 false：session 目录豁免清理；显式给出才纳入候选。 */
  includeSessions?: boolean;
}

export interface CleanResult {
  runsRoot: string;
  dryRun: boolean;
  candidates: CleanCandidate[];
  deleted: string[];
  reclaimedBytes: number;
}

async function dirBytes(path: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      total += await dirBytes(child);
    } else {
      try {
        total += (await stat(child)).size;
      } catch {
        // 竞态删除：忽略即可，不做静默统计以外的处理
      }
    }
  }
  return total;
}

/**
 * 清理旧产物。默认 dry-run：只列出候选与占用空间，`yes: true` 才真正删除。
 * 安全：永远保留最新 `keep` 个；删除前再断言路径在 runsRoot 之内。
 */
export async function cleanRuns(root: string, options: CleanOptions = {}): Promise<CleanResult> {
  const base = runsRoot(root, options.runsDir);
  assertInside(root, base);
  const days = options.days ?? 7;
  const keep = options.keep ?? 5;
  if (!Number.isInteger(days) || days < 0) throw new Error("INVALID_DAYS");
  if (!Number.isInteger(keep) || keep < 0) throw new Error("INVALID_KEEP");

  let names: string[];
  try {
    const resolvedRoot = await realpath(root);
    const resolvedBase = await realpath(base);
    assertInside(resolvedRoot, resolvedBase);
    if ((await lstat(base)).isSymbolicLink()) throw new Error("CLEAN_UNSAFE_LINK");
    names = await readdir(base);
  } catch (error) {
    if (error instanceof Error && error.message === "CLEAN_UNSAFE_LINK") throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { runsRoot: base, dryRun: !options.yes, candidates: [], deleted: [], reclaimedBytes: 0 };
  }

  const dirs: { name: string; path: string; mtimeMs: number }[] = [];
  const sessionDir = /^session-[a-f0-9-]{36}$/;
  for (const name of names) {
    // 恢复能力依赖 session 目录；默认豁免，且 keep 计数不为它们让路。
    if (options.includeSessions !== true && sessionDir.test(name)) continue;
    const path = join(base, name);
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) dirs.push({ name, path, mtimeMs: info.mtimeMs });
    } catch {
      // 目录消失/无权限：跳过，不中断整次清理
    }
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const cutoff = Date.now() - days * 86_400_000;
  const candidates: CleanCandidate[] = [];
  for (const dir of dirs.slice(keep)) {
    if (dir.mtimeMs >= cutoff) continue;
    assertInside(base, dir.path);
    candidates.push({ ...dir, bytes: await dirBytes(dir.path) });
  }

  const deleted: string[] = [];
  let reclaimedBytes = 0;
  if (options.yes) {
    for (const item of candidates) {
      const resolvedBase = await realpath(base);
      assertInside(await realpath(root), resolvedBase);
      if ((await lstat(base)).isSymbolicLink() || (await lstat(item.path)).isSymbolicLink()) throw new Error("CLEAN_UNSAFE_LINK");
      assertInside(resolvedBase, await realpath(item.path));
      await rm(item.path, { recursive: true, force: true });
      deleted.push(item.name);
      reclaimedBytes += item.bytes;
    }
  }
  return { runsRoot: base, dryRun: !options.yes, candidates, deleted, reclaimedBytes };
}
