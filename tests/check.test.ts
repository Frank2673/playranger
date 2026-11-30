import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { pathToFileURL } from "node:url";
import { isCheckEntry, runChecks } from "../packages/runner/src/check.ts";

const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-check-"));

describe("唯一验证入口（11-21）", () => {
  test("入口按真实文件判断，目录别名不会导致验证静默跳过", async () => {
    const root = await tempRoot();
    const actual = join(root, "actual");
    const alias = join(root, "alias");
    await mkdir(actual);
    await writeFile(join(actual, "entry.ts"), "export {};");
    await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");
    expect(isCheckEntry(pathToFileURL(join(actual, "entry.ts")).href, join(alias, "entry.ts"))).toBe(true);
    expect(isCheckEntry(import.meta.url, undefined)).toBe(false);
    expect(isCheckEntry(import.meta.url, join(actual, "entry.ts"))).toBe(false);
  });
  test("全部通过时不落目录，只返回结果", async () => {
    const root = await tempRoot();
    const result = await runChecks(root, {
      steps: [{ name: "noop", command: 'node -e "process.exit(0)"' }],
      runsDir: "runs-check",
    });
    expect(result.ok).toBe(true);
    expect(result.directory).toBeNull();
    expect(result.steps[0]!.exitCode).toBe(0);
  });

  test("失败时归档每一步的日志与 meta，并保留 stdout/stderr", async () => {
    const root = await tempRoot();
    const result = await runChecks(root, {
      steps: [
        { name: "noop", command: 'node -e "process.exit(0)"' },
        { name: "boom", command: 'node -e "console.error(\'boom-out\');process.exit(3)"' },
      ],
      runsDir: "runs-check",
    });
    expect(result.ok).toBe(false);
    expect(result.directory).toContain("check-");
    expect(result.directory).toContain("runs-check");

    const log = await readFile(join(result.directory!, "boom.log"), "utf8");
    expect(log).toContain("boom-out");
    const meta = JSON.parse(await readFile(join(result.directory!, "meta.json"), "utf8")) as {
      ok: boolean; node: string; platform: string; steps: { name: string; exitCode: number }[];
    };
    expect(meta.ok).toBe(false);
    expect(meta.node).toMatch(/^v\d+/);
    expect(meta.platform).toContain("win32");
    expect(meta.steps.map(step => step.name)).toEqual(["noop", "boom"]);
    expect(meta.steps[1]!.exitCode).toBe(3);
  });

  test("alwaysArchive 让成功也归档（便于留痕）", async () => {
    const root = await tempRoot();
    const result = await runChecks(root, {
      steps: [{ name: "noop", command: 'node -e "process.exit(0)"' }],
      runsDir: "runs-check", alwaysArchive: true,
    });
    expect(result.ok).toBe(true);
    expect(result.directory).not.toBeNull();
    const meta = JSON.parse(await readFile(join(result.directory!, "meta.json"), "utf8")) as { ok: boolean };
    expect(meta.ok).toBe(true);
  });
});
