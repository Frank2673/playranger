import { describe, expect, test } from "vitest";
import { finalizeRepro, takeSteps, type Repro, type ReproDraft } from "../packages/runner/src/repro.ts";
import { chooseMinimalPrefix, goalFromRepro, rankRemovalCandidates, terminalEquivalent } from "../packages/runner/src/minimize.ts";

function buildRepro(stepCount: number, ruleIds: string[]): Repro {
  const draft = {
    protocolVersion: "0.2",
    createdAt: "2026-11-11T00:00:00.000Z",
    source: { kind: "artifact", ref: "artifact.json" },
    target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
    timing: { timestepMs: 200, settleMs: 200, prepareMs: 9000, maxSteps: 64 },
    seed: "l6-baseline",
    steps: Array.from({ length: stepCount }, (_, index) => ({
      index,
      action: { channel: "ui", action: { type: "move_to", target: `T${index}`, actionId: `a${index}` } },
      waitMs: 100,
      stateHash: String(index).repeat(32).slice(0, 32),
      note: null,
    })),
    expected: { outcome: "PASSED", ruleIds },
    notes: null,
  } as unknown as ReproDraft;
  return finalizeRepro(draft);
}

describe("差分最小化 v0（T2.1 / D5）", () => {
  test("最短前缀：第 4 步首次同时满足一致与目标", async () => {
    const seen: number[] = [];
    const outcome = await chooseMinimalPrefix(6, async length => {
      seen.push(length);
      return { state: "same", goalMet: length >= 4, ms: 1 };
    });
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(outcome.minimalLength).toBe(4);
    expect(outcome.exhausted).toBe(false);
  });

  test("一致性不达标时继续尝试，不把 goalMet 当通过", async () => {
    const outcome = await chooseMinimalPrefix(3, async length => ({
      state: length === 2 ? "insufficient" : "same",
      goalMet: true,
      ms: 1,
    }));
    expect(outcome.minimalLength).toBe(1);
    expect(outcome.attempts.map(item => item.length)).toEqual([1]);
  });

  test("预算耗尽返回 null 并标记 exhausted", async () => {
    const outcome = await chooseMinimalPrefix(6, async () => ({ state: "introduced", goalMet: false, ms: 1 }), 2);
    expect(outcome.exhausted).toBe(true);
    expect(outcome.minimalLength).toBeNull();
    expect(outcome.attempts).toHaveLength(2);
  });

  test("整条都不达标返回 null（非 exhausted）", async () => {
    const outcome = await chooseMinimalPrefix(3, async () => ({ state: "introduced", goalMet: false, ms: 1 }));
    expect(outcome.minimalLength).toBeNull();
    expect(outcome.exhausted).toBe(false);
    expect(outcome.attempts).toHaveLength(3);
  });

  test("takeSteps：截断后重编号、id 改变、长度受限", () => {
    const repro = buildRepro(6, ["l6.sequence_valid"]);
    const cut = takeSteps(repro, 4);
    expect(cut.steps).toHaveLength(4);
    expect(cut.steps.map(step => step.index)).toEqual([0, 1, 2, 3]);
    expect(cut.id).not.toBe(repro.id);
    expect(takeSteps(repro, 99).steps).toHaveLength(6);
    expect(takeSteps(repro, 0).steps).toHaveLength(1);
  });

  test("takeSteps 保留 legacy 版本，不把 0.1 静默升级成 0.2", () => {
    const current = buildRepro(6, ["l6.sequence_valid"]);
    const { id: _id, ...draftFields } = current;
    const legacy = finalizeRepro({ ...draftFields, protocolVersion: "0.1" } as unknown as ReproDraft);
    expect(legacy.protocolVersion).toBe("0.1");
    expect(takeSteps(legacy, 3).protocolVersion).toBe("0.1");
    expect(takeSteps(current, 3).protocolVersion).toBe("0.2");
  });

  test("目标：sequence_valid 只认 gate.sequenceValid", () => {
    const goal = goalFromRepro(buildRepro(2, ["l6.sequence_valid"]));
    expect(goal?.({ gate: { sequenceValid: true } })).toBe(true);
    expect(goal?.({ gate: { sequenceValid: false } })).toBe(false);
    expect(goal?.(null)).toBe(false);
  });

  test("目标：decoy_trap 要求 failCount>=1 且 submitted 清空", () => {
    const goal = goalFromRepro(buildRepro(2, ["l6.decoy_trap"]));
    expect(goal?.({ gate: { failCount: 1, submitted: [] } })).toBe(true);
    expect(goal?.({ gate: { failCount: 0, submitted: [] } })).toBe(false);
    expect(goal?.({ gate: { failCount: 2, submitted: ["A"] } })).toBe(false);
  });

  test("未知目标返回 null（不猜）", () => {
    expect(goalFromRepro(buildRepro(2, ["chest.reward.once"]))).toBeNull();
  });

  test("删除候选优先序：无状态变化的步骤优先，其余从后往前", () => {
    const steps = [
      { stateHash: "a" }, { stateHash: "b" }, { stateHash: "b" }, { stateHash: "c" },
    ];
    expect(rankRemovalCandidates(steps)).toEqual([2, 3, 1]);
  });

  test("终态等价只比离散投影，位置差异不算不等价", () => {
    const a = { level: "L6", player: { x: 0, y: 1.6, z: 9 }, gate: { sequenceValid: true } };
    const b = { level: "L6", player: { x: 0, y: 1.6, z: 19 }, gate: { sequenceValid: true } };
    const c = { level: "L6", player: { x: 0, y: 1.6, z: 9 }, gate: { sequenceValid: false } };
    expect(terminalEquivalent(a, b)).toBe(true);
    expect(terminalEquivalent(a, c)).toBe(false);
    expect(terminalEquivalent(a, null)).toBe(false);
  });
});
