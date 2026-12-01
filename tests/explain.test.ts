import { describe, expect, test } from "vitest";
import {
  describeRule, explainDemo, explainDeterminism, explainEpisode, explainTuning,
} from "../packages/runner/src/explain.ts";

const base = {
  status: "DEFECT_CONFIRMED", actions: 4, violations: 1, checks: 16,
  violatedRules: ["chest.reward.once"], reproduced: true,
};

describe("人话总结（2026-11-16 可用性）", () => {
  test("确认缺陷时说清「凭什么算数」并给出规则含义", () => {
    const lines = explainDemo({
      ...base, repairStatus: "PATCH_VALIDATED_PENDING_REVIEW",
      casePath: "runs/case-a", patchPath: "runs/repair-b/patch.diff", elapsedMs: 1597,
    }).join("\n");
    expect(lines).toContain("发现缺陷");
    expect(lines).toContain("chest.reward.once");
    expect(lines).toContain("1 条断言失败（共 16 条规则检查）");
    expect(lines).toContain("能复现=true");
    expect(lines).toContain("规则含义：chest.reward.once —— 同一个宝箱第二次打开不应再发奖");
    expect(lines).toContain("没有改你的项目");
    expect(lines).toContain("runs/case-a");
    expect(lines).toContain("runs/repair-b/patch.diff");
    expect(lines).toContain("1597 ms");
  });

  test("没有缺陷时不许说「通过」，要说明这只代表没撞到", () => {
    const lines = explainDemo({
      status: "BUDGET_TRUNCATED", actions: 40, violations: 0, checks: 120, violatedRules: [],
      reproduced: false, repairStatus: null, casePath: "runs/case-c",
      patchPath: null, elapsedMs: 800,
    }).join("\n");
    expect(lines).toContain("未确认缺陷");
    expect(lines).toContain("不代表游戏没问题");
    expect(lines).not.toContain("✔");
    expect(lines).not.toContain("补丁：");
  });

  test("explore 的摘要与 demo 同源但不含修复行", () => {
    const lines = explainEpisode({ ...base, evidencePath: "runs/case-d" }).join("\n");
    expect(lines).toContain("发现缺陷");
    expect(lines).toContain("runs/case-d");
    expect(lines).not.toContain("修复验证");
    const clean = explainEpisode({
      status: "GAME_TERMINATED", actions: 16, violations: 0, checks: 48,
      violatedRules: [], reproduced: false, evidencePath: "runs/case-e",
    }).join("\n");
    expect(clean).toContain("未确认缺陷");
  });

  test("未收录的 ruleId 如实说未收录，不编解释", () => {
    expect(describeRule("some.new.rule")).toContain("未收录");
    expect(describeRule("tick.advances")).toContain("恰好推进 1 个逻辑步");
  });

  test("确定性三项全过时给出三条勾选与报告路径", () => {
    const lines = explainDeterminism({
      deterministic: true, artifactIdentical: true, leakCount: 0,
      digest: "33ae36c4e20618b4", evidencePath: "runs/determinism-x/report.json",
    }).join("\n");
    expect(lines).toContain("✔ 可复现");
    expect(lines).toContain("33ae36c4");
    expect(lines).toContain("✔ 证据字节一致");
    expect(lines).toContain("✔ 无泄漏");
    expect(lines).toContain("report.json");
  });

  test("不可复现或泄漏时必须判红并给下一步", () => {
    const lines = explainDeterminism({
      deterministic: false, artifactIdentical: false, leakCount: 2,
      digest: "deadbeef1234", evidencePath: "runs/determinism-y/report.json",
    }).join("\n");
    expect(lines).toContain("✖ 不可复现");
    expect(lines).toContain("✖ 证据字节不一致");
    expect(lines).toContain("✖ 疑似泄漏：2 处");
  });

  test("调参矩阵摘要说明「不是模型效果」并给出各配置触发数", () => {
    const lines = explainTuning({
      gameId: "grid-fixture", seed: 20261112, rows: 32, discovered: 8,
      modes: [
        { mode: "none", l1: 0, l2: 0, l3: 0 },
        { mode: "L1-L2", l1: 1, l2: 1, l3: 0 },
      ],
      reportPath: "runs/tuning-x/report.md",
    }).join("\n");
    expect(lines).toContain("32 行");
    expect(lines).toContain("8 行");
    expect(lines).toContain("不是 AI");
    expect(lines).toContain("L1-L2：L1=1 L2=1 L3=0");
    expect(lines).toContain("report.md");
  });
});
