import { describe, expect, test } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import type { EpisodeResult } from "../packages/protocol/src/index.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import {
  clusterDefects, reflect, reflectionMarkdown, regression, writeReflection,
} from "../packages/runner/src/reflect.ts";

type Rule = { ruleId: string; passed: boolean };

/** 纯函数只读 steps/status/provider，构造最小EpisodeResult 即可单元测聚类与回归。 */
function fakeResult(status: EpisodeResult["status"], steps: Rule[][]): EpisodeResult {
  return {
    status,
    provider: { mode: "baseline", model: "rule-baseline" },
    steps: steps.map((assertions, index) => ({
      action: { actionId: `action-${index + 1}` },
      assertions: assertions.map(rule => ({
        ...rule, expected: 1, actual: rule.passed ? 1 : 2,
        actionId: `action-${index + 1}`, message: "test",
      })),
    })),
  } as unknown as EpisodeResult;
}

describe("reflect 聚类", () => {
  test("按 ruleId 归并，计次数与受影响步骤，按次数降序", () => {
    const result = fakeResult("DEFECT_CONFIRMED", [
      [{ ruleId: "r1", passed: false }],
      [{ ruleId: "r1", passed: false }, { ruleId: "r2", passed: false }],
    ]);
    const clusters = clusterDefects(result);
    expect(clusters.map(c => c.ruleId)).toEqual(["r1", "r2"]);
    expect(clusters[0]!.occurrences).toBe(2);
    expect(clusters[0]!.steps).toEqual([1, 2]);
    expect(clusters[1]!.occurrences).toBe(1);
  });

  test("真实 duplicate-reward 运行：确认缺陷、不重试、报告含规则与步骤", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const reflection = reflect(result);
    expect(reflection.verdict).toBe("fail");
    expect(reflection.retryRecommended).toBe(false);
    expect(reflection.clusters.some(c => c.ruleId === "chest.reward.once")).toBe(true);
    const markdown = reflectionMarkdown(reflection);
    expect(markdown).toContain("chest.reward.once");
    expect(markdown).toContain("不建议重跑");
    expect(markdown).toContain("不是视觉观察");
  });
});

describe("reflect 回归", () => {
  test("新增 / 已修复 / 仍在各归其位", () => {
    const baseline = fakeResult("DEFECT_CONFIRMED", [
      [{ ruleId: "r1", passed: false }],
      [{ ruleId: "r2", passed: false }],
    ]);
    const current = fakeResult("DEFECT_CONFIRMED", [
      [{ ruleId: "r1", passed: true }],
      [{ ruleId: "r2", passed: false }],
      [{ ruleId: "r3", passed: false }],
    ]);
    const reg = regression(current, baseline);
    expect(reg.new).toEqual(["r3"]);
    expect(reg.resolved).toEqual(["r1"]);
    expect(reg.persistent.map(d => d.ruleId)).toEqual(["r2"]);
    expect(reg.persistent[0]!.trend).toBe("unchanged");
    expect(reg.notRechecked).toEqual([]);
  });

  test("基线违规但本次没再断言 → notRechecked，不算已修复", () => {
    const baseline = fakeResult("DEFECT_CONFIRMED", [[{ ruleId: "r1", passed: false }]]);
    const current = fakeResult("GAME_TERMINATED", [[{ ruleId: "r2", passed: true }]]);
    const reg = regression(current, baseline);
    expect(reg.resolved).toEqual([]);
    expect(reg.notRechecked).toEqual(["r1"]);
    expect(reg.checkSurfaceChanged).toBe(true);
  });

  test("仍在缺陷次数上升判恶化", () => {
    const baseline = fakeResult("DEFECT_CONFIRMED", [[{ ruleId: "r1", passed: false }]]);
    const current = fakeResult("DEFECT_CONFIRMED", [
      [{ ruleId: "r1", passed: false }],
      [{ ruleId: "r1", passed: false }],
    ]);
    expect(regression(current, baseline).persistent[0]!.trend).toBe("worsened");
  });
});

describe("reflect 判定与重试纪律", () => {
  test("预算截断 / 环境失败 → unknown 且建议重跑", () => {
    for (const status of ["BUDGET_TRUNCATED", "ENVIRONMENT_FAILURE"] as const) {
      const reflection = reflect(fakeResult(status, [[{ ruleId: "r1", passed: true }]]));
      expect(reflection.verdict).toBe("unknown");
      expect(reflection.retryRecommended).toBe(true);
    }
  });

  test("完整无违例 → pass、不重试", () => {
    const reflection = reflect(fakeResult("GAME_TERMINATED", [[{ ruleId: "r1", passed: true }]]));
    expect(reflection.verdict).toBe("pass");
    expect(reflection.retryRecommended).toBe(false);
  });

  test("空跑（0 步骤）不判 pass，建议重跑", () => {
    const reflection = reflect(fakeResult("GAME_TERMINATED", []));
    expect(reflection.verdict).toBe("unknown");
    expect(reflection.retryRecommended).toBe(true);
    expect(reflectionMarkdown(reflection)).toContain("没有失败断言");
  });

  test("无基线则不做回归对照", () => {
    const reflection = reflect(fakeResult("GAME_TERMINATED", [[{ ruleId: "r1", passed: true }]]));
    expect(reflection.regression).toBeNull();
    expect(reflectionMarkdown(reflection)).toContain("未提供基线");
  });
});

describe("reflect 证据落盘", () => {
  test("写 reflect.json/md/sha256，sidecar 哈希可复算，溯源用相对名", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playranger-reflect-"));
    const reflection = reflect(fakeResult("DEFECT_CONFIRMED", [[{ ruleId: "r1", passed: false }]]));
    reflection.source = { case: "case-x", baseline: null };
    await writeReflection(dir, reflection);
    const json = await readFile(join(dir, "reflect.json"), "utf8");
    const sidecar = (await readFile(join(dir, "reflect.sha256"), "utf8")).trim();
    expect(sidecar).toBe(sha256(json));
    expect(JSON.parse(json).source.case).toBe("case-x");
    const markdown = await readFile(join(dir, "reflect.md"), "utf8");
    expect(markdown).toContain("证据来源：case `case-x`");
  });

  test("防覆盖：同目录二次写抛错", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playranger-reflect-"));
    const reflection = reflect(fakeResult("GAME_TERMINATED", [[{ ruleId: "r1", passed: true }]]));
    await writeReflection(dir, reflection);
    await expect(writeReflection(dir, reflection)).rejects.toThrow();
  });
});