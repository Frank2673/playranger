import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { proposeRepair, readSourceReproId, validateRepair, PatchProposalSchema } from "../packages/runner/src/repair.ts";
import { collectBuildInfo } from "../packages/runner/src/build-info.ts";
import { readIdentity } from "../packages/runner/src/identity.ts";
import { canonical } from "../packages/protocol/src/index.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
const root = fileURLToPath(new URL("..", import.meta.url));

describe("受限修复配方", () => {
  test("拒绝额外源码、路径和未知配方", () => {
    expect(() => PatchProposalSchema.parse({
      baseSha256: "a".repeat(64), recipe: "guard-opened-before-reward", summary: "x",
      source: "untrusted executable content",
    })).toThrow();
    expect(() => PatchProposalSchema.parse({
      baseSha256: "a".repeat(64), recipe: "disable-tests", summary: "x",
    })).toThrow();
  });
  test("基准哈希不匹配时拒绝补丁", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const proposal = await proposeRepair(root);
    await expect(validateRepair(root, result, { ...proposal, baseSha256: "0".repeat(64) }))
      .rejects.toThrow("PATCH_BASE_MISMATCH");
  });
  test("实际执行可信修复文件并通过冻结验收", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const report = await validateRepair(root, result, await proposeRepair(root));
    expect(report.acceptancePassed).toBe(true);
    expect(report.status).toBe("PATCH_VALIDATED_PENDING_REVIEW");
    expect(report.patchedReplayVerified).toBe(true);
    expect(report.protectedFilesUnchanged).toBe(true);
    expect(report.changeScope.artOrMapChanged).toBe(false);
    expect(report.provenance).toContain("not AI");
    expect(report.buildInfo).toBeNull();
  });
  test("原包身份随新修复产物保存，看板可读取且保留源 episode 摘要", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const buildInfo = await collectBuildInfo(root, { gameId: "grid-fixture", input: "scripted" });
    const report = await validateRepair(root, result, await proposeRepair(root), false, undefined, buildInfo);
    expect(report.buildInfo).toEqual(buildInfo);
    expect(report.sourceEpisodeSha256).toBe(sha256(canonical(result)));
    const directory = dirname(report.patchFile);
    const identity = await readIdentity("repair", async name => {
      try { return JSON.parse(await readFile(join(directory, name), "utf8")); }
      catch { return null; }
    });
    expect(identity.projectId).toBe("grid-fixture");
    expect(identity.buildHash).toBe(buildInfo.buildHash);
    expect(identity.ruleVersion).toBe("chest-v1");
  });
  test("来源构建哈希与当前构建不同，不创建修复", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const buildInfo = await collectBuildInfo(root);
    await expect(validateRepair(root, result, await proposeRepair(root), false, undefined,
      { ...buildInfo, buildHash: "0".repeat(64) })).rejects.toThrow("BUILD_MISMATCH");
  });
  test("源包 reproId 随修复产物落盘，身份层可归链", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const runsDir = `tmp-repair-${randomUUID()}`;
    try {
      const report = await validateRepair(root, result, await proposeRepair(root), false, runsDir, null, "repro-abcdef123456");
      expect(report.reproId).toBe("repro-abcdef123456");
      const directory = dirname(report.patchFile);
      const verification = JSON.parse(await readFile(join(directory, "verification.json"), "utf8")) as { reproId: unknown };
      expect(verification.reproId).toBe("repro-abcdef123456");
      const identity = await readIdentity("repair", async name => {
        try { return JSON.parse(await readFile(join(directory, name), "utf8")); }
        catch { return null; }
      });
      expect(identity.reproId).toBe("repro-abcdef123456");
      expect(identity.sources).toContain("verification.json:reproId");
    } finally {
      await rm(join(root, runsDir), { recursive: true, force: true });
    }
  });
  test("没有源 repro 时 reproId 为 null，不猜", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const runsDir = `tmp-repair-${randomUUID()}`;
    try {
      const report = await validateRepair(root, result, await proposeRepair(root), false, runsDir);
      expect(report.reproId).toBeNull();
      const directory = dirname(report.patchFile);
      const verification = JSON.parse(await readFile(join(directory, "verification.json"), "utf8")) as { reproId: unknown };
      expect(verification.reproId).toBeNull();
      const identity = await readIdentity("repair", async name => {
        try { return JSON.parse(await readFile(join(directory, name), "utf8")); }
        catch { return null; }
      });
      expect(identity.reproId).toBeNull();
    } finally {
      await rm(join(root, runsDir), { recursive: true, force: true });
    }
  });
  test("非法 reproId 具名拒绝，不静默丢弃", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    await expect(validateRepair(root, result, await proposeRepair(root), false, undefined, null, "not-a-repro"))
      .rejects.toThrow("INVALID_REPRO_ID");
    await expect(validateRepair(root, result, await proposeRepair(root), false, undefined, null, "repro-zzz"))
      .rejects.toThrow("INVALID_REPRO_ID");
  });
});

describe("readSourceReproId（只认盘上真实合法的 id）", () => {
  test("合法 repro.json 返回 id", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repair-src-"));
    await writeFile(join(dir, "repro.json"), JSON.stringify({ id: "repro-abcdef123456" }));
    expect(await readSourceReproId(dir)).toBe("repro-abcdef123456");
  });
  test("文件缺失返回 null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repair-src-"));
    expect(await readSourceReproId(dir)).toBeNull();
  });
  test("id 不合法返回 null，不猜", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repair-src-"));
    await writeFile(join(dir, "repro.json"), JSON.stringify({ id: "case-123" }));
    expect(await readSourceReproId(dir)).toBeNull();
  });
  test("JSON 损坏返回 null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repair-src-"));
    await writeFile(join(dir, "repro.json"), "{broken");
    expect(await readSourceReproId(dir)).toBeNull();
  });
});
