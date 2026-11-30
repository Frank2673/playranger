import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CLI 冷启动基线（2026-11-23）。
 *
 * 目的不是刷分，而是防「不小心把 Phaser / Vite 那套拖进 CLI」这类结构性退化：
 * 一旦重型依赖进了启动图，doctor 会从 ~0.9s 掉到数秒，任何机器上都藏不住。
 * 预算取实测中位数的约 3 倍，避免正常波动误伤。
 */
export const perfBudgets = {
  /** doctor 只看配置与能力，必须快。 */
  doctorMs: 2500,
  /** list 只读目录，同量级。 */
  listMs: 2500,
} as const;

export interface CliTiming {
  label: string;
  args: string[];
  timesMs: number[];
  medianMs: number;
  p95Ms: number;
  budgetMs: number | null;
  overBudget: boolean;
}

const selfPath = fileURLToPath(import.meta.url);
const projectRoot = join(dirname(selfPath), "../../..");
const cliPath = join(projectRoot, "packages", "runner", "src", "cli.ts");

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index]!;
}

export function measureCli(
  root: string, label: string, args: string[], runs = 3, budgetMs: number | null = null,
): CliTiming {
  const timesMs: number[] = [];
  for (let index = 0; index < runs; index++) {
    const started = process.hrtime.bigint();
    const run = spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
      cwd: root, encoding: "utf8", timeout: 120_000, env: { ...process.env, PLAYRANGER_NO_UTF8: "1" },
    });
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    if (run.status !== 0) {
      throw new Error(`PERF_COMMAND_FAILED:${label}:${run.status ?? "null"}`);
    }
    timesMs.push(Math.round(elapsed));
  }
  const medianMs = median(timesMs);
  return {
    label, args, timesMs, medianMs, p95Ms: p95(timesMs), budgetMs,
    overBudget: budgetMs !== null && medianMs > budgetMs,
  };
}

export interface PerfResult {
  ok: boolean;
  rows: CliTiming[];
  /** demo 只测一次、不计入判定（它会写 runs/，多跑会污染产物目录）。 */
  demo: CliTiming | null;
}

export function runPerfGate(root: string, options: { runs?: number; includeDemo?: boolean } = {}): PerfResult {
  const runs = options.runs ?? 3;
  const rows = [
    measureCli(root, "doctor", ["doctor"], runs, perfBudgets.doctorMs),
    measureCli(root, "list", ["list", "--limit", "1"], runs, perfBudgets.listMs),
  ];
  const demo = options.includeDemo === false
    ? null
    : measureCli(root, "demo", ["demo", "--json"], 1, null);
  return { ok: rows.every(row => !row.overBudget), rows, demo };
}

async function main(): Promise<void> {
  const root = process.cwd();
  console.log("# CLI 冷启动（每种 3 次取中位数）");
  const result = runPerfGate(root);
  for (const row of result.rows) {
    const verdict = row.overBudget ? "FAIL" : "PASS";
    console.log(`  ${verdict} ${row.label.padEnd(8)} median=${row.medianMs}ms p95=${row.p95Ms}ms`
      + ` budget=${row.budgetMs}ms  [${row.timesMs.join(", ")}]`);
  }
  if (result.demo) {
    console.log(`  INFO demo     ${result.demo.timesMs[0]}ms（含探索+回放+修复，不计预算）`);
  }
  console.log(result.ok ? "DONE PASS" : "DONE FAIL");
  if (!result.ok) process.exitCode = 1;
}

const entry = process.argv[1];
if (entry && resolve(entry) === resolve(selfPath)) {
  await main();
}
