import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot } from "./paths.ts";
import { runPreflightRules } from "./preflight-rules.ts";
import { runAssetClosure } from "./asset-closure.ts";
import { runPreflightBudget } from "./preflight-budget.ts";
import { collectEvidence, diffEvidence, type DiffResult } from "./preflight-diff.ts";

/**
 * 体检套件（T2.2 / D15，2026-11-10）。
 *
 * 一条命令串起三个阶段（按需启用）：
 *   preflight-rules（配置不变量） → asset-closure（GUID 闭包） → preflight-budget（包体预测）
 * 产物统一落进同一个目录，因此可以直接被 `preflight-diff` 或本命令的 `--baseline` 消费。
 *
 * 判据：单次 ≤60s、只读、失败给证据。超时与不可比都算阻塞，不降级为提示。
 */

export interface SuiteOptions {
  projectRoot: string;
  rulesPack?: string | null;
  scans?: string[];
  budgetPlan?: string | null;
  baselineDir?: string | null;
  maxSeconds?: number;
}

export interface SuiteStage {
  name: "rules" | "closure" | "budget";
  ran: boolean;
  ok: boolean | null;
  ms: number;
  findings: number;
}

export interface SuiteResult {
  directory: string;
  stages: SuiteStage[];
  elapsedMs: number;
  budgetExceeded: boolean;
  blocking: boolean;
  diff: DiffResult | null;
}

export const SUITE_BUDGET_SECONDS = 60;

export async function runPreflightSuite(
  options: SuiteOptions, root: string, runsDir?: string,
): Promise<SuiteResult> {
  const scans = (options.scans ?? []).filter(Boolean);
  const hasRules = Boolean(options.rulesPack);
  const hasClosure = scans.length > 0;
  const hasBudget = Boolean(options.budgetPlan);
  if (!hasRules && !hasClosure && !hasBudget) throw new Error("SUITE_NO_STAGE");

  const startedAt = Date.now();
  const directory = join(runsRoot(root, runsDir), `preflight-suite-${startedAt}`);
  await mkdir(directory, { recursive: true });
  const stages: SuiteStage[] = [];

  if (hasRules) {
    const stageStartedAt = Date.now();
    const result = await runPreflightRules(options.projectRoot, root, runsDir, options.rulesPack!);
    await cp(join(result.directory, "report.json"), join(directory, "report.json"));
    stages.push({
      name: "rules", ran: true, ok: result.report.ok,
      ms: Date.now() - stageStartedAt, findings: result.report.findings.length,
    });
  } else {
    stages.push({ name: "rules", ran: false, ok: null, ms: 0, findings: 0 });
  }

  if (hasClosure) {
    const stageStartedAt = Date.now();
    const result = await runAssetClosure(options.projectRoot, scans, root, runsDir);
    await cp(join(result.directory, "closure.json"), join(directory, "closure.json"));
    stages.push({
      name: "closure", ran: true, ok: result.report.ok,
      ms: Date.now() - stageStartedAt, findings: result.report.findings.length,
    });
  } else {
    stages.push({ name: "closure", ran: false, ok: null, ms: 0, findings: 0 });
  }

  if (hasBudget) {
    const stageStartedAt = Date.now();
    const result = await runPreflightBudget(options.budgetPlan!, root, runsDir);
    await cp(join(result.directory, "budget.json"), join(directory, "budget.json"));
    stages.push({
      name: "budget", ran: true, ok: !result.overBudget,
      ms: Date.now() - stageStartedAt, findings: result.overBudget ? 1 : 0,
    });
  } else {
    stages.push({ name: "budget", ran: false, ok: null, ms: 0, findings: 0 });
  }

  const elapsedMs = Date.now() - startedAt;
  const maxSeconds = options.maxSeconds ?? SUITE_BUDGET_SECONDS;
  const budgetExceeded = elapsedMs > maxSeconds * 1000;

  let diff: DiffResult | null = null;
  if (options.baselineDir) {
    const baseline = await collectEvidence(options.baselineDir);
    const current = await collectEvidence(directory);
    diff = diffEvidence(baseline, current);
    await writeFile(join(directory, "diff.json"), JSON.stringify(diff, null, 2));
  }

  const stageFailed = stages.some(stage => stage.ran && stage.ok === false);
  const diffBlocking = diff !== null && (diff.introduced.length > 0 || !diff.comparable);
  const blocking = stageFailed || budgetExceeded || diffBlocking;

  await writeFile(join(directory, "suite.json"), JSON.stringify({
    projectRoot: options.projectRoot,
    stages, elapsedMs, maxSeconds, budgetExceeded, blocking,
    diff: diff === null ? null : {
      introduced: diff.introduced.length,
      persistent: diff.persistent.length,
      resolved: diff.comparable ? diff.resolved.length : null,
      changed: diff.changed.length,
      comparable: diff.comparable,
      scopeMismatch: diff.scopeMismatch,
    },
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Preflight suite",
    "",
    `- 项目：${options.projectRoot}`,
    `- 耗时：**${elapsedMs}ms** / 预算 ${maxSeconds}s → ${budgetExceeded ? "**超预算**" : "在预算内"}`,
    `- 结论：**${blocking ? "FAIL" : "PASS"}**`,
    "",
    "| 阶段 | 是否执行 | 结果 | 耗时 | 判定数 |",
    "|---|---|---|---|---|",
    ...stages.map(stage =>
      `| ${stage.name} | ${stage.ran ? "是" : "否"} | ${stage.ok === null ? "-" : stage.ok ? "PASS" : "FAIL"} | ${stage.ms}ms | ${stage.findings} |`),
    "",
    ...(diff === null ? [] : [
      "## 与基线对比",
      "",
      `- 可比：${diff.comparable ? "是" : "否"}（${diff.reason}）`,
      `- 新增 ${diff.introduced.length} / 仍在 ${diff.persistent.length} / 已消失 ${diff.comparable ? diff.resolved.length : "不判定"} / 变化 ${diff.changed.length}`,
      "",
    ]),
    "## 口径",
    "",
    "- 三阶段都只读项目；产物只落 runs/。",
    "- 任一阶段 FAIL、超 60s、或与基线不可比 → 整体 FAIL（不降级为提示）。",
    "- 未启用的阶段记为「否」，不把「没跑」当「通过」。",
  ].join("\n"));

  return { directory, stages, elapsedMs, budgetExceeded, blocking, diff };
}
