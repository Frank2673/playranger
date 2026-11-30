import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  PerfInputSchema, evaluatePerf, frameStats, runPerfGate, slopePerMinute,
} from "../packages/runner/src/perf-gate.ts";

const budget = { p95Ms: 33.3, stallMs: 100, maxStalls: 0, memorySlopeMbPerMin: null, minSamples: 60 };

const input = (overrides: Record<string, unknown> = {}) => PerfInputSchema.parse({
  version: "0.1", label: "t", budget, ...overrides,
});

describe("性能守门（T2.5 / D26）", () => {
  test("p95 与卡顿帧统计", () => {
    const frames = [...Array(100).fill(6), 30, 120];
    const stats = frameStats(frames, 100);
    expect(stats.samples).toBe(102);
    expect(stats.maxMs).toBe(120);
    expect(stats.stalls).toBe(1);
    expect(stats.p50Ms).toBe(6);
  });

  test("p95 超预算 → high；平均帧不参与判定", () => {
    // 10% 的帧慢（p95 会被拉到 80ms）；若只有 1% 慢，p95 仍应合格——这正是不用平均值/最大值的原因。
    const verdict = evaluatePerf(input({ frames: [...Array(90).fill(5), ...Array(10).fill(80)] }));
    expect(verdict.findings.map(item => item.code)).toContain("FRAME_P95_EXCEEDED");
    expect(verdict.blocking).toBe(true);
  });

  test("仅 1% 的帧慢时 p95 仍然合格（不误报）", () => {
    const verdict = evaluatePerf(input({ frames: [...Array(99).fill(5), 80] }));
    expect(verdict.findings.map(item => item.code)).not.toContain("FRAME_P95_EXCEEDED");
  });

  test("样本不足 → medium（不阻塞，但标注）", () => {
    const verdict = evaluatePerf(input({ frames: [5, 6, 7] }));
    expect(verdict.findings.some(item => item.code === "INSUFFICIENT_SAMPLES")).toBe(true);
    expect(verdict.blocking).toBe(false);
  });

  test("NaN 帧被识别，不参与统计", () => {
    const frames = [...Array(60).fill(6), Number.NaN];
    const verdict = evaluatePerf(input({ frames }));
    expect(verdict.findings.some(item => item.code === "NON_FINITE_SAMPLE")).toBe(true);
    expect(verdict.stats?.samples).toBe(60);
  });

  test("内存斜率：最小二乘 + 超预算判红", () => {
    expect(slopePerMinute([{ t: 0, mb: 100 }, { t: 1, mb: 102 }, { t: 2, mb: 104 }])).toBe(2);
    const verdict = evaluatePerf(PerfInputSchema.parse({
      version: "0.1", label: "soak", budget: { ...budget, memorySlopeMbPerMin: 1 },
      aggregates: { p50Ms: 6, p95Ms: 7, maxMs: 9, samples: 240, stalls: 0 },
      memory: [{ t: 0, mb: 100 }, { t: 1, mb: 102 }, { t: 2, mb: 105 }],
    }));
    expect(verdict.slopeMbPerMin).toBe(2.5);
    expect(verdict.findings.some(item => item.code === "MEMORY_SLOPE_EXCEEDED")).toBe(true);
  });

  test("只有 1 个内存点 → 不判斜率（不猜）", () => {
    expect(slopePerMinute([{ t: 0, mb: 100 }])).toBeNull();
    const verdict = evaluatePerf(input({
      aggregates: { p50Ms: 6, p95Ms: 7, maxMs: 9, samples: 240, stalls: 0 },
      memory: [{ t: 0, mb: 100 }],
    }));
    expect(verdict.slopeMbPerMin).toBeNull();
    expect(verdict.findings).toEqual([]);
  });

  test("分段指出最差的一段", () => {
    const verdict = evaluatePerf(input({
      frames: Array(120).fill(6),
      segments: [{ name: "L6", p95Ms: 8 }, { name: "L7", p95Ms: 24 }],
    }));
    expect(verdict.worstSegment?.name).toBe("L7");
  });

  test("既无 frames 也无 aggregates 明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "perf-"));
    const path = join(root, "in.json");
    await writeFile(path, JSON.stringify({ version: "0.1", budget }));
    await expect(runPerfGate(path, root)).rejects.toThrow("PERF_INPUT_EMPTY");
  });
});
