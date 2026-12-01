import { describe, expect, test } from "vitest";
import {
  SAMPLE_STABLE_COUNT, discreteDigest, discreteProjection, sampleObservation,
} from "../packages/runner/src/repro.ts";

/**
 * D4 / H-A 最小可证伪实验（纯逻辑层）。
 * 用预设序列驱动 read()，gapMs=0 让单测瞬时完成；真实浏览器连跑见 G1。
 */
function reader<T>(values: readonly T[]) {
  let index = 0;
  return {
    read: async (): Promise<T> => values[Math.min(index++, values.length - 1)]!,
    get calls() { return index; },
  };
}

const baseGate = { pattern: "A[BC]{2}", submitted: ["A"], nextStation: 1, sequenceValid: false, failCount: 0 };

const obs = (over: Record<string, unknown> = {}) => ({
  level: "L6",
  status: "arrived",
  actionId: "move:1",
  legalActions: ["move_to"],
  gate: { ...baseGate, submitted: [...baseGate.submitted] },
  tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: true }],
  player: { x: 0, y: 1.6, z: 9, grounded: true },
  ...over,
});

const fast = { gapMs: 0 };

describe("D4 单一采样口径（sampleObservation）", () => {
  test("离散投影 + grounded 都连续稳定 K 次才收敛，且 K 来自共用常量", async () => {
    const r = reader([obs(), obs(), obs()]);
    const result = await sampleObservation(r.read, fast);
    expect(result.diagnostic.settled).toBe(true);
    expect(result.diagnostic.stableCount).toBe(SAMPLE_STABLE_COUNT);
    expect(result.diagnostic.keyStableCount).toBeGreaterThanOrEqual(SAMPLE_STABLE_COUNT);
    expect(result.diagnostic.groundedStable).toBe(true);
    expect(result.diagnostic.grounded).toBe(true);
    expect(result.diagnostic.reads).toBe(SAMPLE_STABLE_COUNT);
    expect(r.calls).toBe(SAMPLE_STABLE_COUNT);
  });

  test("grounded 翻转会推迟收敛：跳跃/下落中的过渡态不被采信", async () => {
    const airborne = obs({ player: { x: 0, y: 2.4, z: 9, grounded: false } });
    const r = reader([obs(), airborne, airborne, airborne, airborne]);
    const result = await sampleObservation(r.read, fast);
    // 全程落地只需 K 次读取；这里 grounded 从 true→false 重置了计数。
    expect(r.calls).toBeGreaterThan(SAMPLE_STABLE_COUNT);
    expect(result.diagnostic.grounded).toBe(false);
    expect(result.diagnostic.groundedStable).toBe(true);
    expect(result.diagnostic.settled).toBe(true);
  });

  test("grounded 只进诊断、绝不进哈希（离散摘要剔除整块 player）", () => {
    const grounded = obs();
    const airborne = obs({ player: { x: 0, y: 8.8, z: 9, grounded: false } });
    expect(discreteDigest(grounded)).toBe(discreteDigest(airborne));
    expect(discreteProjection(grounded)).not.toHaveProperty("player");
  });

  test("收敛不足时如实标 settled=false（降级采样，不冒充干净证据）", async () => {
    const changing = Array.from({ length: 10 }, (_, i) =>
      obs({ gate: { ...baseGate, submitted: [], failCount: i } }));
    const r = reader(changing);
    const result = await sampleObservation(r.read, { gapMs: 0, maxReads: 5 });
    expect(result.diagnostic.settled).toBe(false);
    expect(result.diagnostic.reads).toBe(5);
    expect(result.diagnostic.keyStableCount).toBeLessThan(SAMPLE_STABLE_COUNT);
  });

  test("采样返回的是最后一次读到的观测，不是窗口起点", async () => {
    const first = obs({ status: "idle" });
    const stable = obs({ status: "arrived" });
    const result = await sampleObservation(reader([first, stable, stable, stable]).read, fast);
    expect((result.value as { status: string }).status).toBe("arrived");
    expect(result.diagnostic.settled).toBe(true);
  });
});

describe("D4 失败条件：不得靠剔除玩法语义字段凑 6/6", () => {
  /**
   * 这是防幻觉的显式闸门：若有人为了把 matched 凑到 6/6 而把离散层越削越薄，
   * 这些断言会立刻变红。允许剔除的只有瞬态字段与连续坐标。
   */
  test("status/actionId/legalActions/gate.*/tokens[].armed 任一变化都必须换摘要", () => {
    const base = obs();
    const variants: Record<string, unknown>[] = [
      { status: "timeout" },
      { actionId: "move:2" },
      { legalActions: [] },
      { gate: { ...baseGate, failCount: 1 } },
      { gate: { ...baseGate, submitted: ["A", "B"] } },
      { gate: { ...baseGate, nextStation: 2 } },
      { gate: { ...baseGate, sequenceValid: true } },
      { gate: { ...baseGate, pattern: "XYZ" } },
      { tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: false }] },
      { tokens: [] },
      { level: "L7" },
    ];
    const digest = discreteDigest(base);
    for (const variant of variants) {
      expect(discreteDigest(obs(variant)), `字段变化必须影响摘要：${JSON.stringify(Object.keys(variant))}`)
        .not.toBe(digest);
    }
  });

  test("只有瞬态字段与连续坐标允许被剔除", () => {
    const base = obs();
    const variants: Record<string, unknown>[] = [
      { frame: 9999 },
      { perf: { p95Ms: 31 } },
      { time: 12345, timestamp: 999 },
      { player: { x: 5, y: 30, z: 99, grounded: true } },
      { player: { x: 0, y: 1.6, z: 9, grounded: false } },
      { tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: true, x: 7, y: 8, z: 9 }] },
    ];
    const digest = discreteDigest(base);
    for (const variant of variants) {
      expect(discreteDigest(obs(variant)), `不该影响摘要的字段：${JSON.stringify(Object.keys(variant))}`)
        .toBe(digest);
    }
  });
});
