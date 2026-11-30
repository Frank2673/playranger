import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { runsRoot } from "./paths.ts";

/**
 * 性能守门（T2.5 / D26，2026-11-10）。
 *
 * 与已有能力的分工：
 * - `patrol` 已经会采 p50/p95/卡顿帧并与基线比比值（**周期巡检**）；
 * - 这里补两件它没有的：**soak 内存斜率**（最小二乘）与**统一判定**（可消费 l6 聚合或原始帧序列）。
 *
 * 不做资源归因的猜测：只有输入里带分段（segments）时，才指出"哪一段最差"。
 */

export const PerfBudgetSchema = z.object({
  p95Ms: z.number().positive().max(10000),
  stallMs: z.number().positive().max(10000).default(100),
  maxStalls: z.number().int().min(0).max(1_000_000).default(0),
  /** MiB/分钟；null 表示不判。 */
  memorySlopeMbPerMin: z.number().positive().max(1000).nullable().default(null),
  minSamples: z.number().int().min(1).max(1_000_000).default(60),
}).strict();

export const PerfInputSchema = z.object({
  version: z.literal("0.1"),
  label: z.string().min(1).max(80).default("run"),
  /** 原始帧时间（毫秒）；与 aggregates 二选一。NaN 允许进入，由评估层报出来而不是静默丢弃。 */
  frames: z.array(z.union([z.number(), z.nan()])).max(200_000).optional(),
  /** 已有聚合（例如 l6 artifact 的 perf 段）。 */
  aggregates: z.object({
    p50Ms: z.number(),
    p95Ms: z.number(),
    maxMs: z.number(),
    samples: z.number().int().min(0),
    stalls: z.number().int().min(0),
  }).strict().optional(),
  /** 内存序列：t 为分钟。 */
  memory: z.array(z.object({ t: z.number().min(0), mb: z.number() }).strict()).max(100_000).default([]),
  /** 分段（关卡/场景）p95，用于指出最差的一段。 */
  segments: z.array(z.object({ name: z.string().min(1).max(80), p95Ms: z.number() }).strict()).max(200).default([]),
  budget: PerfBudgetSchema,
}).strict();

export type PerfInput = z.infer<typeof PerfInputSchema>;
export type PerfBudget = z.infer<typeof PerfBudgetSchema>;

export interface FrameStats {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  stalls: number;
  stallRatio: number;
}

export function frameStats(frames: readonly number[], stallMs: number): FrameStats {
  if (frames.length === 0) {
    return { samples: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, stalls: 0, stallRatio: 0 };
  }
  const sorted = [...frames].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
  const stalls = frames.filter(value => value > stallMs).length;
  return {
    samples: frames.length,
    p50Ms: Math.round(at(0.5) * 100) / 100,
    p95Ms: Math.round(at(0.95) * 100) / 100,
    maxMs: Math.round(sorted[sorted.length - 1]! * 100) / 100,
    stalls,
    stallRatio: Math.round((stalls / frames.length) * 1000) / 1000,
  };
}

/** 最小二乘斜率（单位/分钟）；样本 <2 返回 null。 */
export function slopePerMinute(points: readonly { t: number; mb: number }[]): number | null {
  if (points.length < 2) return null;
  const n = points.length;
  const meanT = points.reduce((sum, point) => sum + point.t, 0) / n;
  const meanY = points.reduce((sum, point) => sum + point.mb, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (const point of points) {
    numerator += (point.t - meanT) * (point.mb - meanY);
    denominator += (point.t - meanT) ** 2;
  }
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 1000;
}

export interface PerfFinding {
  code:
    | "FRAME_P95_EXCEEDED"
    | "STALL_COUNT_EXCEEDED"
    | "MEMORY_SLOPE_EXCEEDED"
    | "INSUFFICIENT_SAMPLES"
    | "NON_FINITE_SAMPLE";
  severity: "high" | "medium";
  message: string;
}

export interface PerfVerdict {
  label: string;
  stats: FrameStats | null;
  slopeMbPerMin: number | null;
  worstSegment: { name: string; p95Ms: number } | null;
  findings: PerfFinding[];
  blocking: boolean;
}

export function evaluatePerf(input: PerfInput): PerfVerdict {
  const budget = input.budget;
  const findings: PerfFinding[] = [];

  let stats: FrameStats | null = null;
  if (input.frames) {
    const bad = input.frames.filter(value => !Number.isFinite(value));
    if (bad.length > 0) {
      findings.push({
        code: "NON_FINITE_SAMPLE", severity: "high",
        message: `帧时间里有 ${bad.length} 个非有限值（NaN/Infinity），不能当性能数据`,
      });
    }
    stats = frameStats(input.frames.filter(Number.isFinite), budget.stallMs);
    if (stats.samples < budget.minSamples) {
      findings.push({
        code: "INSUFFICIENT_SAMPLES", severity: "medium",
        message: `只有 ${stats.samples} 帧，少于要求 ${budget.minSamples}；结论仅供参考`,
      });
    }
    if (stats.p95Ms > budget.p95Ms) {
      findings.push({
        code: "FRAME_P95_EXCEEDED", severity: "high",
        message: `p95=${stats.p95Ms}ms 超过预算 ${budget.p95Ms}ms（p50=${stats.p50Ms}，最大 ${stats.maxMs}）`,
      });
    }
    if (stats.stalls > budget.maxStalls) {
      findings.push({
        code: "STALL_COUNT_EXCEEDED", severity: "high",
        message: `卡顿帧 ${stats.stalls} 次（>${budget.stallMs}ms）超过预算 ${budget.maxStalls}`,
      });
    }
  } else if (input.aggregates) {
    const aggregates = input.aggregates;
    stats = {
      samples: aggregates.samples, p50Ms: aggregates.p50Ms, p95Ms: aggregates.p95Ms,
      maxMs: aggregates.maxMs, stalls: aggregates.stalls,
      stallRatio: aggregates.samples === 0 ? 0 : Math.round((aggregates.stalls / aggregates.samples) * 1000) / 1000,
    };
    if (aggregates.samples < budget.minSamples) {
      findings.push({
        code: "INSUFFICIENT_SAMPLES", severity: "medium",
        message: `聚合样本只有 ${aggregates.samples} 帧，少于要求 ${budget.minSamples}`,
      });
    }
    if (aggregates.p95Ms > budget.p95Ms) {
      findings.push({
        code: "FRAME_P95_EXCEEDED", severity: "high",
        message: `p95=${aggregates.p95Ms}ms 超过预算 ${budget.p95Ms}ms`,
      });
    }
    if (aggregates.stalls > budget.maxStalls) {
      findings.push({
        code: "STALL_COUNT_EXCEEDED", severity: "high",
        message: `卡顿帧 ${aggregates.stalls} 次超过预算 ${budget.maxStalls}`,
      });
    }
  }

  const slope = slopePerMinute(input.memory);
  if (slope !== null && budget.memorySlopeMbPerMin !== null && slope > budget.memorySlopeMbPerMin) {
    findings.push({
      code: "MEMORY_SLOPE_EXCEEDED", severity: "high",
      message: `内存增长 ${slope} MiB/分钟超过预算 ${budget.memorySlopeMbPerMin}（soak 泄漏迹象）`,
    });
  }

  const worstSegment = input.segments.length === 0
    ? null
    : [...input.segments].sort((a, b) => b.p95Ms - a.p95Ms)[0]!;

  return {
    label: input.label, stats, slopeMbPerMin: slope, worstSegment, findings,
    blocking: findings.some(item => item.severity === "high"),
  };
}

export interface PerfRunResult {
  directory: string;
  verdict: PerfVerdict;
  elapsedMs: number;
}

export async function runPerfGate(
  inputPath: string, root: string, runsDir?: string,
): Promise<PerfRunResult> {
  const startedAt = Date.now();
  const input = PerfInputSchema.parse(JSON.parse(await readFile(inputPath, "utf8")));
  if (input.frames === undefined && input.aggregates === undefined) {
    throw new Error("PERF_INPUT_EMPTY");
  }
  const verdict = evaluatePerf(input);
  const directory = join(runsRoot(root, runsDir), `perf-gate-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "perf.json"), JSON.stringify(verdict, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Perf gate",
    "",
    `- 来源：${verdict.label}`,
    `- 帧：${verdict.stats ? `${verdict.stats.samples} 帧，p50 ${verdict.stats.p50Ms}ms / p95 ${verdict.stats.p95Ms}ms / max ${verdict.stats.maxMs}ms，卡顿 ${verdict.stats.stalls}` : "未提供"}`,
    `- 内存斜率：${verdict.slopeMbPerMin === null ? "未提供（需要 ≥2 个采样点）" : `${verdict.slopeMbPerMin} MiB/分钟`}`,
    `- 最差分段：${verdict.worstSegment === null ? "未提供" : `${verdict.worstSegment.name}（p95 ${verdict.worstSegment.p95Ms}ms）`}`,
    `- 结论：**${verdict.blocking ? "FAIL" : "PASS"}**`,
    "",
    ...(verdict.findings.length === 0
      ? ["未超预算。"]
      : ["| 判定 | 级别 | 说明 |", "|---|---|---|",
        ...verdict.findings.map(item => `| ${item.code} | ${item.severity} | ${item.message} |`)]),
    "",
    "## 口径",
    "",
    "- 平均帧不作为判据：只看 p95 与卡顿帧。",
    "- 内存斜率用最小二乘；样本 <2 不判（不猜）。",
    "- 分段只报「最差的一段」；没有分段数据就不做归因。",
    "- 软件渲染（SwiftShader）的帧时间不代表硬件性能，调用方应在输入里排除。",
  ].join("\n"));

  return { directory, verdict, elapsedMs: Date.now() - startedAt };
}
