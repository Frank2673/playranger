import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  discreteDigest, draftFromUiRun, finalizeRepro, parseRepro, takeSteps, type Repro,
} from "./repro.ts";
import { runReproReplayRecord, type ReplayState } from "./repro-replay.ts";
import { executeSequence, type SequenceRun } from "./sequence-run.ts";
import { runsRoot } from "./paths.ts";

/**
 * 差分最小化 v0（T2.1 / D5，2026-11-10）。
 *
 * 只做一件事：找出「最短前缀」——前 k 步既逐步一致（`same`），又达成记录声明的目标。
 * 每轮都用真实重放验证，不靠静态推测。
 *
 * 为什么前缀就够：第 k 步之后的状态只由前 k 个动作决定，截断不改变历史。
 */

export type Goal = (projection: unknown) => boolean;

/** L6 目标：从记录里的 ruleIds 推出「什么算达成」；未知目标明确拒绝，不猜。 */
export function goalFromRepro(repro: Repro): Goal | null {
  const rules = repro.expected.ruleIds;
  if (rules.includes("l6.sequence_valid")) {
    return projection =>
      (projection as { gate?: { sequenceValid?: unknown } } | null)?.gate?.sequenceValid === true;
  }
  if (rules.includes("l6.decoy_trap")) {
    return projection => {
      const gate = (projection as { gate?: { failCount?: unknown; submitted?: unknown } } | null)?.gate;
      return typeof gate?.failCount === "number" && gate.failCount >= 1
        && Array.isArray(gate.submitted) && gate.submitted.length === 0;
    };
  }
  return null;
}

export interface PrefixAttempt {
  length: number;
  state: ReplayState;
  goalMet: boolean;
  ms: number;
}

export interface MinimizeOutcome {
  originalLength: number;
  minimalLength: number | null;
  attempts: PrefixAttempt[];
  exhausted: boolean;
  reason: string;
}

/**
 * 线性扫描最短前缀（序列很短，线性比二分更好解释、也避免"非单调"假设）。
 * `evaluate` 注入真实重放，便于纯单测。
 */
export async function chooseMinimalPrefix(
  total: number,
  evaluate: (length: number) => Promise<{ state: ReplayState; goalMet: boolean; ms: number }>,
  maxEvaluations = 8,
): Promise<MinimizeOutcome> {
  const attempts: PrefixAttempt[] = [];
  for (let length = 1; length <= total; length++) {
    if (attempts.length >= maxEvaluations) {
      return {
        originalLength: total, minimalLength: null, attempts, exhausted: true,
        reason: `达到评估上限 ${maxEvaluations}，未找到可验证的最短前缀`,
      };
    }
    const result = await evaluate(length);
    attempts.push({ length, ...result });
    if (result.state === "same" && result.goalMet) {
      return {
        originalLength: total, minimalLength: length, attempts, exhausted: false,
        reason: `前 ${length} 步即可逐步一致并达成目标`,
      };
    }
  }
  return {
    originalLength: total, minimalLength: null, attempts, exhausted: false,
    reason: "整条序列也未能同时做到「逐步一致」与「达成目标」",
  };
}

async function readBounded(path: string): Promise<string> {
  if ((await stat(path)).size > 8_000_000) throw new Error("ARTIFACT_TOO_LARGE");
  return readFile(path, "utf8");
}

export interface MinimizeRunResult {
  directory: string;
  originalLength: number;
  minimizedLength: number | null;
  minimizedId: string | null;
  evaluations: number;
  elapsedMs: number;
  reason: string;
}

/**
 * 删除候选优先序（D6）：
 * 1) 离散状态与上一步相同的步骤（很可能没产生状态推进，先试）；
 * 2) 其余从后往前（后面的步骤更可能是收尾动作）。
 */
export function rankRemovalCandidates(steps: readonly { stateHash: string | null }[]): number[] {
  const noChange: number[] = [];
  const others: number[] = [];
  for (let index = 1; index < steps.length; index++) {
    const current = steps[index]?.stateHash ?? null;
    const previous = steps[index - 1]?.stateHash ?? null;
    (current !== null && current === previous ? noChange : others).push(index);
  }
  return [...noChange, ...others.reverse()];
}

/** 终态等价：只比离散投影（位置不参与）。任一侧缺失一律不判等价。 */
export function terminalEquivalent(a: unknown, b: unknown): boolean {
  if (a === null || b === null || a === undefined || b === undefined) return false;
  return discreteDigest(a) === discreteDigest(b);
}

/** 目标是否"在过程中达成过"：整条序列末尾常有 reset，终态必然看不出目标。 */
function goalMetInRun(run: SequenceRun, goal: Goal): boolean {
  if (run.projections.length > 0) return run.projections.some(projection => goal(projection));
  return goal(run.finalProjection);
}

export interface DeepMinimizeResult extends MinimizeRunResult {
  mode: "deep";
  removedSteps: number[];
  prepareMsBefore: number;
  prepareMsAfter: number;
  baselineDigest: string | null;
  verifiedSame: boolean;
}

/**
 * 最小化 v1（D6）：删中间步骤 + 压缩 prepareMs，每步都用真实执行验证。
 *
 * 语义澄清（v1 的前提）：
 * - `timing.prepareMs` = 首个动作前的**真实等待**（可压缩）；
 * - `step.waitMs` = 该步的**结算超时预算**，不是采样延迟（压缩它只降低等待上限）。
 *
 * 判据：目标仍达成 + 终态离散投影不变（等价），而不是逐步哈希（删步骤后历史本就变了）。
 */
export async function runReproMinimizeDeep(
  reproPath: string, root: string, runsDir?: string,
  options: { maxEvaluations?: number } = {},
): Promise<DeepMinimizeResult> {
  const repro = parseRepro(JSON.parse(await readBounded(reproPath)));
  const goal = goalFromRepro(repro);
  if (!goal) throw new Error("MINIMIZE_GOAL_UNKNOWN");

  const budget = options.maxEvaluations ?? 6;
  const startedAt = Date.now();
  let evaluations = 0;

  const baseline = await executeSequence(repro, repro.steps);
  evaluations += 1;
  if (baseline.readyMs === null || !goalMetInRun(baseline, goal)) {
    return {
      directory: "", mode: "deep", originalLength: repro.steps.length, minimizedLength: null,
      minimizedId: null, evaluations, elapsedMs: Date.now() - startedAt,
      reason: "基线执行未达成目标（或未就绪），不做最小化", removedSteps: [],
      prepareMsBefore: repro.timing.prepareMs ?? 0, prepareMsAfter: repro.timing.prepareMs ?? 0,
      baselineDigest: baseline.finalDigest || null, verifiedSame: false,
    };
  }

  let current = repro.steps.slice();
  let lastRun = baseline;
  const removedSteps: number[] = [];
  let reason = "无可继续删除的步骤";

  while (current.length > 1 && evaluations < budget) {
    const candidates = rankRemovalCandidates(current);
    let accepted = false;
    for (const index of candidates) {
      if (evaluations >= budget) break;
      const candidateSteps = current.filter((_step, position) => position !== index);
      const run = await executeSequence(repro, candidateSteps);
      evaluations += 1;
      if (goalMetInRun(run, goal) && terminalEquivalent(baseline.finalProjection, run.finalProjection)) {
        removedSteps.push(current[index]?.index ?? index);
        current = candidateSteps;
        lastRun = run;
        accepted = true;
        reason = `删除 1 步后仍达成目标且终态等价（剩余 ${current.length} 步）`;
        break;
      }
    }
    if (!accepted) break;
  }

  // 压缩 prepareMs：每次减半，只接受"目标达成 + 终态等价"的结果。
  const prepareBefore = repro.timing.prepareMs ?? 0;
  let prepareAfter = prepareBefore;
  if (prepareBefore > 0 && evaluations < budget) {
    const candidate = Math.floor(prepareBefore / 2);
    const run = await executeSequence(repro, current, { prepareMs: candidate });
    evaluations += 1;
    if (goalMetInRun(run, goal) && terminalEquivalent(baseline.finalProjection, run.finalProjection)) {
      prepareAfter = candidate;
      lastRun = run;
      reason += `；prepareMs ${prepareBefore}→${candidate}`;
    } else {
      reason += "；prepareMs 无法压缩（减半后目标不再达成）";
    }
  }

  const directory = join(runsRoot(root, runsDir), `repro-minimize-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  const originalPassed = repro.expected.outcome === "PASSED";
  const minimized = finalizeRepro(draftFromUiRun({
    game: repro.target.game,
    url: repro.target.url ?? "",
    buildHash: repro.target.buildHash,
    viewport: repro.target.viewport ?? null,
    timestepMs: repro.timing.timestepMs,
    settleMs: repro.timing.settleMs,
    prepareMs: prepareAfter,
    seed: repro.seed,
    sourceRef: "artifact.json",
    steps: lastRun.steps,
    passed: originalPassed,
    ruleIds: repro.expected.ruleIds,
  }));
  await writeFile(join(directory, "minimized.json"), JSON.stringify(minimized, null, 2));

  // 闭环：重录之后必须能原样重放（same），否则这份最小记录不可信。
  const verification = await runReproReplayRecord(minimized, root, runsDir);
  evaluations += 1;
  const verifiedSame = verification.state === "same";

  await writeFile(join(directory, "result.json"), JSON.stringify({
    mode: "deep",
    sourceId: repro.id,
    originalLength: repro.steps.length,
    minimizedLength: minimized.steps.length,
    minimizedId: minimized.id,
    removedSteps,
    prepareMsBefore: prepareBefore,
    prepareMsAfter: prepareAfter,
    evaluations,
    elapsedMs: Date.now() - startedAt,
    baselineDigest: baseline.finalDigest,
    verifiedSame,
    verificationState: verification.state,
    reason,
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Repro minimize (deep)",
    "",
    `- source: ${repro.id}（${repro.steps.length} 步，prepareMs=${prepareBefore}）`,
    `- 结果: ${minimized.steps.length} 步（${minimized.id}），prepareMs=${prepareAfter}`,
    `- 删除的步骤序号: ${removedSteps.length > 0 ? removedSteps.join(",") : "(无)"}`,
    `- 评估次数: ${evaluations}，耗时: ${Date.now() - startedAt} ms`,
    `- 结论: ${reason}`,
    `- 重放验证: ${verifiedSame ? "same（可原样重放）" : `**${verification.state}**（不可信，需人工核查）`}`,
    "",
    "## 判据",
    "",
    "- 删除/压缩只在「目标仍达成」且「终态离散投影不变」时被接受；位置与逐步哈希不参与（删步骤后历史本就变了）。",
    "- 接受后必须重录并重放一次：`same` 才算闭环完成。",
    "- 达成不等于玩法正确：只表示更短的序列仍能复现同一终态。",
  ].join("\n"));

  return {
    directory, mode: "deep",
    originalLength: repro.steps.length,
    minimizedLength: minimized.steps.length,
    minimizedId: minimized.id,
    evaluations,
    elapsedMs: Date.now() - startedAt,
    reason,
    removedSteps,
    prepareMsBefore: prepareBefore,
    prepareMsAfter: prepareAfter,
    baselineDigest: baseline.finalDigest || null,
    verifiedSame,
  };
}

export async function runReproMinimize(
  reproPath: string, root: string, runsDir?: string, options: { maxEvaluations?: number } = {},
): Promise<MinimizeRunResult> {
  const repro = parseRepro(JSON.parse(await readBounded(reproPath)));
  const goal = goalFromRepro(repro);
  if (!goal) throw new Error("MINIMIZE_GOAL_UNKNOWN");

  const startedAt = Date.now();
  const outcome = await chooseMinimalPrefix(repro.steps.length, async length => {
    const stepStartedAt = Date.now();
    const replay = await runReproReplayRecord(takeSteps(repro, length), root, runsDir);
    return { state: replay.state, goalMet: goal(replay.finalProjection), ms: Date.now() - stepStartedAt };
  }, options.maxEvaluations ?? 8);

  const directory = join(runsRoot(root, runsDir), `repro-minimize-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  const minimized = outcome.minimalLength === null ? null : takeSteps(repro, outcome.minimalLength);
  if (minimized) await writeFile(join(directory, "minimized.json"), JSON.stringify(minimized, null, 2));
  await writeFile(join(directory, "result.json"), JSON.stringify({ ...outcome, minimizedId: minimized?.id ?? null }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Repro minimize",
    "",
    `- source: ${repro.id}（${repro.steps.length} 步）`,
    `- 最短前缀: ${outcome.minimalLength === null ? "(未找到)" : `${outcome.minimalLength} 步（${minimized?.id ?? ""}）`}`,
    `- 结论: ${outcome.reason}`,
    "",
    "## 每轮验证（真实重放）",
    "",
    "| 前缀长度 | 判定 | 目标达成 | 耗时(ms) |",
    "|---|---|---|---|",
    ...outcome.attempts.map(item => `| ${item.length} | ${item.state} | ${item.goalMet ? "是" : "否"} | ${item.ms} |`),
    "",
    "## 结论边界",
    "",
    "- 只验证「前缀」缩减，未做任意子序列删除；`waitMs`/`prepareMs` 未压缩。",
    "- `minimalLength` 只在「逐步一致 + 目标达成」同时成立时给出；预算耗尽或无解均返回 null，不猜。",
    "- 达成不等于玩法正确，只表示这条路径在更短步骤内仍可复现同一目标状态。",
  ].join("\n"));

  return {
    directory,
    originalLength: outcome.originalLength,
    minimizedLength: outcome.minimalLength,
    minimizedId: minimized?.id ?? null,
    evaluations: outcome.attempts.length,
    elapsedMs: Date.now() - startedAt,
    reason: outcome.reason,
  };
}
