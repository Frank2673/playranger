import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { reportMarkdown } from "../packages/runner/src/report.ts";
import {
  episodeDigest, scanArtifactForLeaks, verifyDeterminism,
} from "../packages/runner/src/determinism.ts";

const tempRoot = (prefix: string) => mkdtemp(join(tmpdir(), prefix));

describe("证据脱敏与确定性（2026-11-14）", () => {
  test("同构建两次跑出同一份内容与同一套证据字节", async () => {
    const root = await tempRoot("playranger-det-");
    const report = await verifyDeterminism(root, { scenario: "duplicate-reward" });
    expect(report.deterministic).toBe(true);
    expect(report.artifactIdentical).toBe(true);
    expect(report.leaks).toEqual([]);
    expect(report.digests[0]).toMatch(/^[a-f0-9]{64}$/);
  });

  test("摘要对状态变化敏感（篡改金币即变）", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const before = episodeDigest(result);
    const tampered = structuredClone(result);
    tampered.steps[0]!.after.coins += 1;
    expect(episodeDigest(tampered)).not.toBe(before);
  });

  test("泄漏扫描能抓到绝对路径与凭据样式", async () => {
    const root = await tempRoot("playranger-leak-");
    const directory = join(root, "case");
    await mkdir(directory);
    await writeFile(join(directory, "result.json"),
      JSON.stringify({ path: "C:\\Users\\someone\\secret", note: root }));
    await writeFile(join(directory, "model-calls.jsonl"),
      JSON.stringify({ header: "Bearer abcdefgh12345678" }) + "\n");
    const findings = await scanArtifactForLeaks(directory, root);
    expect(findings.map(item => item.pattern).sort()).toEqual(
      ["bearer-token", "root-path", "windows-drive-path"].sort());
    expect(findings.every(item => item.file.length > 0)).toBe(true);
  });

  test("干净证据目录不产生泄漏", async () => {
    const root = await tempRoot("playranger-clean-");
    const directory = join(root, "case");
    await mkdir(directory);
    await writeFile(join(directory, "report.md"), "# 报告\n\n没有路径与凭据。\n");
    expect(await scanArtifactForLeaks(directory, root)).toEqual([]);
  });

  test("报告含四节且不写本机绝对路径", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const markdown = reportMarkdown(result);
    for (const heading of ["## 结论", "## 证据", "## 限制", "## 未知（未验证）"]) {
      expect(markdown).toContain(heading);
    }
    expect(markdown).not.toContain(process.cwd());
    expect(markdown).toContain("`result.json`");
  });
});
