import { mkdir, mkdtemp, stat, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { assertInside, isSafeRunsDir, runsRoot } from "../packages/runner/src/paths.ts";
import { cleanRuns } from "../packages/runner/src/clean.ts";

const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-clean-"));

async function makeRun(root: string, name: string, ageDays: number): Promise<string> {
  const path = join(root, "runs", name);
  await mkdir(path, { recursive: true });
  const when = new Date(Date.now() - ageDays * 86_400_000);
  await utimes(path, when, when);
  return path;
}

describe("runsDir 与清理（11-19）", () => {
  test("runsRoot 默认 runs，自定义时拼接在 root 下", async () => {
    const root = await tempRoot();
    expect(runsRoot(root)).toBe(join(root, "runs"));
    expect(runsRoot(root, "runs-dev")).toBe(join(root, "runs-dev"));
    expect(runsRoot(root, "  ")).toBe(join(root, "runs"));
  });

  test("runsDir 只接受仓库内相对目录", () => {
    expect(isSafeRunsDir("runs-dev")).toBe(true);
    expect(isSafeRunsDir("out/runs")).toBe(true);
    expect(isSafeRunsDir("C:/tmp/runs")).toBe(false);
    expect(isSafeRunsDir("/tmp/runs")).toBe(false);
    expect(isSafeRunsDir("../escape")).toBe(false);
    expect(isSafeRunsDir("a/../../b")).toBe(false);
    expect(isSafeRunsDir("   ")).toBe(false);
    expect(isSafeRunsDir(".")).toBe(false);
    expect(isSafeRunsDir(".playraanger-local")).toBe(false);
    expect(isSafeRunsDir("runs/.git")).toBe(false);
  });

  test("assertInside 拒绝越界与自身", async () => {
    const root = await tempRoot();
    const base = join(root, "runs");
    expect(() => assertInside(base, base)).toThrow("PATH_OUTSIDE_RUNS");
    expect(() => assertInside(base, join(base, "..", "x"))).toThrow("PATH_OUTSIDE_RUNS");
    expect(() => assertInside(base, join(base, "case-a"))).not.toThrow();
  });

  test("默认 dry-run：只列候选，不删任何目录", async () => {
    const root = await tempRoot();
    await makeRun(root, "case-new", 0);
    await makeRun(root, "case-old-1", 10);
    await makeRun(root, "case-old-2", 20);
    const result = await cleanRuns(root, { days: 7, keep: 1 });
    expect(result.dryRun).toBe(true);
    expect(result.candidates.map(item => item.name).sort()).toEqual(["case-old-1", "case-old-2"]);
    expect(result.deleted).toEqual([]);
    expect(result.candidates.every(item => item.bytes >= 0)).toBe(true);
    // 目录仍然存在
    await expect(stat(join(root, "runs", "case-old-1"))).resolves.toBeTruthy();
  });

  test("--yes 才删除，并保留最新 keep 个", async () => {
    const root = await tempRoot();
    await makeRun(root, "case-new", 0);
    await makeRun(root, "case-old-1", 10);
    await makeRun(root, "case-old-2", 20);
    const result = await cleanRuns(root, { days: 7, keep: 2, yes: true });
    expect(result.dryRun).toBe(false);
    expect(result.deleted).toEqual(["case-old-2"]);
    await expect(stat(join(root, "runs", "case-old-2"))).rejects.toThrow();
    await expect(stat(join(root, "runs", "case-old-1"))).resolves.toBeTruthy();
  });

  test("目录不存在时安全返回空结果", async () => {
    const root = await tempRoot();
    const result = await cleanRuns(root, { days: 0, keep: 0, yes: true });
    expect(result.candidates).toEqual([]);
    expect(result.deleted).toEqual([]);
  });

  test("非法参数报具名错误", async () => {
    const root = await tempRoot();
    await expect(cleanRuns(root, { days: -1 })).rejects.toThrow("INVALID_DAYS");
    await expect(cleanRuns(root, { keep: -1 })).rejects.toThrow("INVALID_KEEP");
  });
  test("runs 根为目录链接时拒绝清理，不触及外部目标", async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await mkdir(join(outside, "case-protected"));
    await symlink(outside, join(root, "runs"), process.platform === "win32" ? "junction" : "dir");
    await expect(cleanRuns(root, { yes: true, days: 0, keep: 0 })).rejects.toThrow();
    await expect(stat(join(outside, "case-protected"))).resolves.toBeTruthy();
  });
});
