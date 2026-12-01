import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { classifyPlatform, judgeMatrix, runMatrix, type PlatformSummary } from "../packages/runner/src/matrix.ts";
import { platformRegistry } from "../packages/runner/src/platforms.ts";
import type { PlatformRun } from "../packages/runner/src/platforms.ts";
import { finalizeRepro, type ReproDraft } from "../packages/runner/src/repro.ts";

const run = (digest: string | null, error: string | null = null): PlatformRun => ({
  platform: "webgl", repeat: 1, digest, ms: 10, error,
});

const summary = (
  platform: "webgl" | "desktop", available: boolean,
  classification: PlatformSummary["classification"], digest: string | null,
): PlatformSummary => ({
  platform, available, reason: "", runs: [], digest, classification, quarantined: classification === "flaky",
});

describe("跨端矩阵（T2.4 / D21）", () => {
  test("同平台多次一致 → consistent；不一致 → flaky 且隔离", () => {
    expect(classifyPlatform([run("a"), run("a")]).classification).toBe("consistent");
    const flaky = classifyPlatform([run("a"), run("b")]);
    expect(flaky.classification).toBe("flaky");
    expect(flaky.quarantined).toBe(true);
    expect(flaky.digest).toBeNull();
  });

  test("任一次报错 → failed", () => {
    const failed = classifyPlatform([run("a"), run(null, "PLATFORM_NOT_READY")]);
    expect(failed.classification).toBe("failed");
  });

  test("只有一个平台可用时不给跨端结论", () => {
    const verdict = judgeMatrix([
      summary("webgl", true, "consistent", "a"),
      summary("desktop", false, "unavailable", null),
    ]);
    expect(verdict.crossPlatform.comparable).toBe(false);
    expect(verdict.blocking).toBe(false);
    expect(verdict.reason).toContain("跨端比较不可用");
  });

  test("两个平台终态不同 → 阻塞", () => {
    const verdict = judgeMatrix([
      summary("webgl", true, "consistent", "a"),
      summary("desktop", true, "consistent", "b"),
    ]);
    expect(verdict.crossPlatform.comparable).toBe(true);
    expect(verdict.blocking).toBe(true);
    expect(verdict.crossPlatform.divergent).toEqual(["webgl", "desktop"]);
  });

  test("两个平台终态相同 → 通过", () => {
    const verdict = judgeMatrix([
      summary("webgl", true, "consistent", "a"),
      summary("desktop", true, "consistent", "a"),
    ]);
    expect(verdict.crossPlatform.uniqueDigests).toBe(1);
    expect(verdict.blocking).toBe(false);
  });

  test("注册表如实标注 desktop 不可用及原因", () => {
    const desktop = platformRegistry().find(item => item.id === "desktop");
    expect(desktop?.available).toBe(false);
    expect(desktop?.stateSource).toBe("none");
    expect(desktop?.reason).toContain("状态桥");
  });

  test("只跑 desktop 时不启动浏览器，直接标不可用", async () => {
    const root = await mkdtemp(join(tmpdir(), "matrix-"));
    const repro = finalizeRepro({
      protocolVersion: "0.2",
      createdAt: "2026-11-11T00:00:00.000Z",
      source: { kind: "artifact", ref: "artifact.json" },
      target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
      timing: { timestepMs: 200, settleMs: 200, prepareMs: 0, maxSteps: 8 },
      seed: "matrix",
      steps: [{
        index: 0,
        action: { channel: "ui", action: { type: "reset", actionId: "r1" } },
        waitMs: 10, stateHash: null, note: null,
      }],
      expected: { outcome: "PASSED", ruleIds: [] },
      notes: null,
    } as unknown as ReproDraft);
    const path = join(root, "repro.json");
    await writeFile(path, JSON.stringify(repro));

    const result = await runMatrix(path, root, { platforms: ["desktop"], repeats: 1 });
    expect(result.verdict.platforms[0]?.classification).toBe("unavailable");
    expect(result.verdict.blocking).toBe(false);
    expect(result.elapsedMs).toBeLessThan(5000);
  });
});
