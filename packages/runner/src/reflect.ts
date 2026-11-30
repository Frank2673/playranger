import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpisodeResult } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";

/**
 * L5 反思（2026-11-28）：把一次 episode 的失败断言聚成缺陷簇， optionally 与基线 run 做回归对照，
 * 并给出「要不要重跑」的流程提示。全程只读结构化状态断言，不调用模型、不做视觉观察、不编造严重度。
 *
 * 纪律：
 * - 聚类按 ruleId 归并；规则面不提供 severity/category，故不分级，只报次数与受影响步骤。
 * - 回归只在同一检查面内比较：基线违规但本次没再断言的规则记 notRechecked，不算「已修复」。
 * - 重试建议是流程提示，不自动重跑、不改文件；确认缺陷重跑无意义，应进修复流程。
 */

export interface DefectExample {
  /** 1-based 步骤序号。 */
  step: number;
  actionId: string;
  expected: number;
  actual: number;
  message: string;
}

export interface DefectCluster {
  ruleId: string;
  occurrences: number;
  steps: number[];
  actionIds: string[];
  examples: DefectExample[];
}

export interface RegressionDelta {
  ruleId: string;
  baselineOccurrences: number;
  currentOccurrences: number;
  trend: "worsened" | "improved" | "unchanged";
}

export interface RegressionResult {
  /** 本次新出现的违规规则。 */
  new: string[];
  /** 基线违规、本次仍断言且已通过 → 已修复。 */
  resolved: string[];
  /** 两边都违规，附次数趋势。 */
  persistent: RegressionDelta[];
  /** 基线违规但本次检查面没覆盖 → 不能判已修复。 */
  notRechecked: string[];
  checkSurfaceChanged: boolean;
}

export interface Reflection {
  status: EpisodeResult["status"];
  provider: { mode: string; model: string };
  actions: number;
  checks: number;
  violations: number;
  clusters: DefectCluster[];
  regression: RegressionResult | null;
  retryRecommended: boolean;
  retryReason: string;
  verdict: "pass" | "fail" | "unknown";
  limitations: string[];
  /** 证据溯源（相对目录名，不写本机绝对路径）；由 CLI 落盘前填入。 */
  source?: { case: string; baseline: string | null };
}

const EXAMPLE_CAP = 3;

function failedAssertions(result: EpisodeResult) {
  return result.steps.flatMap((step, index) =>
    step.assertions.filter(check => !check.passed).map(check => ({ step: index + 1, check })));
}

function checkedRules(result: EpisodeResult): Set<string> {
  return new Set(result.steps.flatMap(step => step.assertions.map(check => check.ruleId)));
}

/** 按 ruleId 聚类失败断言；例子封顶，避免长轨迹把报告撑爆。 */
export function clusterDefects(result: EpisodeResult): DefectCluster[] {
  const groups = new Map<string, DefectCluster>();
  for (const { step, check } of failedAssertions(result)) {
    let cluster = groups.get(check.ruleId);
    if (!cluster) {
      cluster = { ruleId: check.ruleId, occurrences: 0, steps: [], actionIds: [], examples: [] };
      groups.set(check.ruleId, cluster);
    }
    cluster.occurrences += 1;
    if (!cluster.steps.includes(step)) cluster.steps.push(step);
    if (!cluster.actionIds.includes(check.actionId)) cluster.actionIds.push(check.actionId);
    if (cluster.examples.length < EXAMPLE_CAP) {
      cluster.examples.push({
        step, actionId: check.actionId,
        expected: check.expected, actual: check.actual, message: check.message,
      });
    }
  }
  return [...groups.values()].sort((a, b) =>
    b.occurrences - a.occurrences || a.ruleId.localeCompare(b.ruleId));
}

function occurrencesByRule(result: EpisodeResult): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { check } of failedAssertions(result)) {
    counts.set(check.ruleId, (counts.get(check.ruleId) ?? 0) + 1);
  }
  return counts;
}

/**
 * 跨 run 回归：以 ruleId 为缺陷身份。检查面（被断言的规则集合）不一致时，
 * 基线违规但本次没再断言的规则归 notRechecked，不冒充「已修复」。
 */
export function regression(current: EpisodeResult, baseline: EpisodeResult): RegressionResult {
  const currentCounts = occurrencesByRule(current);
  const baselineCounts = occurrencesByRule(baseline);
  const currentChecked = checkedRules(current);
  const baselineChecked = checkedRules(baseline);

  const newRules: string[] = [];
  const persistent: RegressionDelta[] = [];
  for (const [ruleId, currentOccurrences] of currentCounts) {
    const baselineOccurrences = baselineCounts.get(ruleId);
    if (baselineOccurrences === undefined) {
      newRules.push(ruleId);
    } else {
      persistent.push({
        ruleId, baselineOccurrences, currentOccurrences,
        trend: currentOccurrences > baselineOccurrences ? "worsened"
          : currentOccurrences < baselineOccurrences ? "improved" : "unchanged",
      });
    }
  }

  const resolved: string[] = [];
  const notRechecked: string[] = [];
  for (const ruleId of baselineCounts.keys()) {
    if (currentCounts.has(ruleId)) continue;
    if (currentChecked.has(ruleId)) resolved.push(ruleId);
    else notRechecked.push(ruleId);
  }

  const checkSurfaceChanged = baselineChecked.size !== currentChecked.size
    || [...baselineChecked].some(ruleId => !currentChecked.has(ruleId));

  newRules.sort();
  resolved.sort();
  notRechecked.sort();
  persistent.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
  return { new: newRules, resolved, persistent, notRechecked, checkSurfaceChanged };
}

function retryAdvice(result: EpisodeResult, clusters: DefectCluster[]): { recommended: boolean; reason: string } {
  if (result.status === "BUDGET_TRUNCATED" || result.status === "ENVIRONMENT_FAILURE") {
    return {
      recommended: true,
      reason: "运行未完整或环境失败，不是确认缺陷；建议放宽预算或修复环境后重跑，再下结论。",
    };
  }
  if (clusters.length > 0) {
    return {
      recommended: false,
      reason: "已确认规则违例，重跑不会改变结果；应进入修复流程（repair），而非重试。",
    };
  }
  if (result.steps.length === 0) {
    return {
      recommended: true,
      reason: "没有已提交步骤，本次未实际测试；建议重跑以获得有效轨迹，空跑不代表通过。",
    };
  }
  if (result.status === "GAME_TERMINATED") {
    return { recommended: false, reason: "运行完整且无规则违例；无需重跑。" };
  }
  return {
    recommended: false,
    reason: "状态与证据不一致（DEFECT_CONFIRMED 却无违例簇）；需人工核查，不自动重跑。",
  };
}

function verdictOf(result: EpisodeResult, clusters: DefectCluster[]): Reflection["verdict"] {
  if (clusters.length > 0) return "fail";
  if (result.steps.length === 0) return "unknown";
  if (result.status === "GAME_TERMINATED") return "pass";
  return "unknown";
}

const baseLimitations = [
  "反思基于结构化状态断言，不是视觉观察；不含美术、手感与帧时序结论。",
  "聚类按 ruleId 归并；规则面未提供严重度元数据，故不编造分级。",
  "回归只在同一检查面内比较；本次未覆盖的旧违规记 notRechecked，不算已修复。",
  "重试建议是流程提示，不自动执行重跑或修改任何文件。",
];

/** 反思一次 episode；给定基线则附回归对照。纯函数，证据全部来自传入的已校验 result。 */
export function reflect(result: EpisodeResult, baseline?: EpisodeResult): Reflection {
  const clusters = clusterDefects(result);
  const checks = result.steps.flatMap(step => step.assertions);
  const advice = retryAdvice(result, clusters);
  const limitations = [...baseLimitations];
  if (result.provider.mode === "baseline") {
    limitations.push("规则基线不是 AI；本反思不调用模型，不含模型增益结论。");
  }
  if (baseline && regression(result, baseline).checkSurfaceChanged) {
    limitations.push("两次运行检查面不一致，回归对照仅供参考，不能据此宣称整体已修复。");
  }
  return {
    status: result.status,
    provider: { mode: result.provider.mode, model: result.provider.model },
    actions: result.steps.length,
    checks: checks.length,
    violations: checks.filter(check => !check.passed).length,
    clusters,
    regression: baseline ? regression(result, baseline) : null,
    retryRecommended: advice.recommended,
    retryReason: advice.reason,
    verdict: verdictOf(result, clusters),
    limitations,
  };
}

const trendLabel: Record<RegressionDelta["trend"], string> = {
  worsened: "恶化", improved: "减轻", unchanged: "持平",
};

/** 人话反思报告：结论 / 缺陷聚类 / 回归 / 重试建议 / 限制。只写能从证据读出的事实。 */
export function reflectionMarkdown(reflection: Reflection): string {
  const lines: string[] = [
    "# PlayRanger 反思报告", "",
    "## 结论", "",
    `- 判定：**${reflection.verdict}**（pass=完整无违例 / fail=确认缺陷 / unknown=未完整或不一致）`,
    `- 运行状态：${reflection.status}`,
    `- 执行源：${reflection.provider.mode} / ${reflection.provider.model}`,
    `- 动作 ${reflection.actions}；断言 ${reflection.checks}；违规 ${reflection.violations}；缺陷簇 ${reflection.clusters.length}`,
    ...(reflection.source
      ? [`- 证据来源：case \`${reflection.source.case}\`${reflection.source.baseline ? `；基线 \`${reflection.source.baseline}\`` : ""}`]
      : []),
    "",
    "## 缺陷聚类（按 ruleId，不分级）", "",
  ];
  if (reflection.clusters.length === 0) {
    lines.push("本次没有失败断言。不代表视觉/手感无问题——那些未验证。", "");
  } else {
    for (const cluster of reflection.clusters) {
      lines.push(
        `- \`${cluster.ruleId}\`：${cluster.occurrences} 次；步骤 ${cluster.steps.join("、")}；动作 ${cluster.actionIds.join("、")}`,
      );
      for (const example of cluster.examples) {
        lines.push(
          `  - 第 ${example.step} 步 / ${example.actionId}：预期 ${example.expected}，实际 ${example.actual}。${example.message}`,
        );
      }
    }
    lines.push("");
  }

  lines.push("## 回归对照", "");
  const reg = reflection.regression;
  if (!reg) {
    lines.push("未提供基线（--baseline），不做回归对照。", "");
  } else {
    lines.push(
      `- 新增：${reg.new.length ? reg.new.map(rule => `\`${rule}\``).join("、") : "无"}`,
      `- 已修复：${reg.resolved.length ? reg.resolved.map(rule => `\`${rule}\``).join("、") : "无"}`,
      `- 未复检（不算已修复）：${reg.notRechecked.length ? reg.notRechecked.map(rule => `\`${rule}\``).join("、") : "无"}`,
    );
    if (reg.persistent.length) {
      lines.push("- 仍在：");
      for (const delta of reg.persistent) {
        lines.push(
          `  - \`${delta.ruleId}\`：${delta.baselineOccurrences} → ${delta.currentOccurrences} 次（${trendLabel[delta.trend]}）`,
        );
      }
    } else {
      lines.push("- 仍在：无");
    }
    if (reg.checkSurfaceChanged) lines.push("- 注意：两次检查面不一致，对照仅供参考。");
    lines.push("");
  }

  lines.push(
    "## 重试建议", "",
    `- ${reflection.retryRecommended ? "建议重跑" : "不建议重跑"}：${reflection.retryReason}`, "",
    "## 限制", "",
    ...reflection.limitations.map(item => `- ${item}`),
    "",
  );
  return lines.join("\n");
}

/**
 * 落盘可复算证据包：reflect.json + reflect.md + reflect.sha256（镜像 coverage/impact 的 sidecar 约定）。
 * 只写新目录、flag wx 防覆盖；哈希证明文件未被改动，不证明日志内容真实。
 */
export async function writeReflection(directory: string, reflection: Reflection): Promise<void> {
  await mkdir(directory, { recursive: true });
  const json = JSON.stringify(reflection, null, 2);
  await writeFile(join(directory, "reflect.json"), json, { flag: "wx" });
  await writeFile(join(directory, "reflect.md"), reflectionMarkdown(reflection), { flag: "wx" });
  await writeFile(join(directory, "reflect.sha256"), `${sha256(json)}\n`, { flag: "wx" });
}