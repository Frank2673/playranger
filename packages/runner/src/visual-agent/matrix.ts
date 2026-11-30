import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { VisualRunReportSchema, type VisualRunReport } from "../../../protocol/src/visual-agent.ts";
import "./grid-lab-profile.ts";
import "./signal-sort-profile.ts";
import { defaultTargetUrl } from "./local-targets.ts";
import { getGameProfile, type GameId, type VisualArm } from "./profile.ts";
import { runVisualEpisode, type RunVisualEpisodeOptions } from "./runtime.ts";
import type { StructuredProvider } from "./model-policy.ts";

const DEFAULT_SEEDS = Array.from({ length: 12 }, (_, index) => index + 1);
const DEFAULT_GAMES: readonly GameId[] = ["grid-lab", "signal-sort"];
const DEFAULT_ARMS: readonly VisualArm[] = ["baseline", "vlm"];
const DEFAULT_MAX_ACTIONS = 24;
const DEFAULT_MAX_FRAMES = 200;
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFECT_CODES: Record<GameId, string> = {
  "grid-lab": "REWARD_REPEATED",
  "signal-sort": "DUPLICATE_SUBMIT_REWARDED",
};

export interface VisualMatrixPlanOptions {
  outputDir: string;
  games?: readonly GameId[];
  seeds?: readonly number[];
  arms?: readonly VisualArm[];
  maxActions?: number;
  maxFrames?: number;
  timeoutMs?: number;
}

export interface VisualMatrixRunPlan {
  ordinal: number;
  gameId: GameId;
  seed: number;
  fixture: string;
  arm: VisualArm;
  path: string;
  maxActions: number;
  maxFrames: number;
  timeoutMs: number;
}

export interface VisualMatrixPlan {
  schemaVersion: "1.0";
  outputDir: string;
  games: GameId[];
  seeds: number[];
  arms: VisualArm[];
  maxActions: number;
  maxFrames: number;
  timeoutMs: number;
  runs: VisualMatrixRunPlan[];
}

export type VisualMatrixEpisodeRunner = (options: RunVisualEpisodeOptions) => Promise<VisualRunReport>;

export interface VisualMatrixOptions extends VisualMatrixPlanOptions {
  resume?: boolean;
  provider?: StructuredProvider;
  signal?: AbortSignal;
  baseUrl?: string;
  browserChannel?: string;
  headed?: boolean;
  onRunComplete?: (run: VisualRunReport) => void;
  episodeRunner?: VisualMatrixEpisodeRunner;
}

export interface VisualMatrixUsage {
  calls: number;
  successes: number;
  failures: number;
  timeouts: number;
  aborts: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  planningLatencyP95Ms: number | null;
}

export interface VisualMatrixCost {
  estimatedUsd: number | null;
  reason: "MODEL_PRICING_NOT_CONFIGURED" | "LOCAL_HARDWARE_NOT_METERED" | "PRICED";
}

export interface VisualMatrixRunRecord {
  gameId: GameId;
  seed: number;
  fixture: string;
  arm: VisualArm;
  path: string;
  directory: string;
  profileVersion: string;
  status: VisualRunReport["status"];
  reason: string;
  actions: number;
  attempts: number;
  illegalActions: number;
  modelCalls: number;
  initialFrameSha256: string | null;
  p95ActionLatencyMs: number;
  p95PlanningLatencyMs: number | null;
  modelUsage: VisualMatrixUsage | null;
  cost: VisualMatrixCost | null;
  defectDetected: boolean;
  elapsedMs: number;
  maxActions: number;
  maxFrames: number;
  timeoutMs: number;
}

export interface VisualMatrixPair {
  gameId: GameId;
  seed: number;
  fixture: string;
  baseline: VisualMatrixRunRecord | null;
  vlm: VisualMatrixRunRecord | null;
  status: "valid" | "incomplete" | "invalid";
  reason: string | null;
}

export interface VisualMatrixInterval {
  successes: number;
  total: number;
  rate: number | null;
  lower: number | null;
  upper: number | null;
}

export interface VisualMatrixArmSummary {
  arm: VisualArm;
  runs: number;
  qaSuccess: VisualMatrixInterval;
  taskCompletion: VisualMatrixInterval;
  defectDetection: VisualMatrixInterval;
  falsePositive: VisualMatrixInterval;
  illegalActions: { rejected: number; attempts: number; rate: number | null };
  planningLatencyP95Ms: number | null;
  actionLatencyP95Ms: number | null;
  modelCalls: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedUsd: number | null;
  costReason: VisualMatrixCost["reason"];
}

export interface VisualMatrixSummary {
  schemaVersion: "1.0";
  baseline: VisualMatrixArmSummary;
  vlm: VisualMatrixArmSummary;
  byGame: { gameId: GameId; baseline: VisualMatrixArmSummary; vlm: VisualMatrixArmSummary }[];
}

export interface VisualMatrixReport {
  schemaVersion: "1.0";
  outputDir: string;
  plannedRuns: number;
  executedRuns: number;
  resumedRuns: number;
  validPairs: number;
  invalidPairs: number;
  incompletePairs: number;
  stopped: boolean;
  runs: VisualMatrixRunRecord[];
  pairs: VisualMatrixPair[];
  summary: VisualMatrixSummary;
}

interface StoredMatrix {
  schemaVersion: "1.0";
  outputDir: string;
  plan: Omit<VisualMatrixPlan, "schemaVersion" | "outputDir" | "runs">;
  runs: VisualMatrixRunRecord[];
}

function matrixError(code: string, cause?: unknown): Error {
  const error = new Error(code, cause === undefined ? undefined : { cause });
  error.name = code;
  return error;
}

function uniqueValues<T>(values: readonly T[], code: string): T[] {
  if (!Array.isArray(values) || values.length === 0 || new Set(values).size !== values.length) {
    throw matrixError(code);
  }
  return [...values];
}

function validBudget(value: number, maximum: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw matrixError(code);
  return value;
}

function padSeed(seed: number): string {
  return String(seed).padStart(2, "0");
}

function planToPath(plan: Pick<VisualMatrixRunPlan, "gameId" | "seed" | "fixture" | "arm">): string {
  return `runs/${plan.gameId}/seed-${padSeed(plan.seed)}/${plan.fixture}/${plan.arm}`;
}

export function planVisualMatrix(options: VisualMatrixPlanOptions): VisualMatrixPlan {
  if (!options || typeof options.outputDir !== "string" || !options.outputDir.trim()) {
    throw matrixError("VISUAL_MATRIX_OUTPUT_INVALID");
  }
  const games = uniqueValues(options.games ?? DEFAULT_GAMES, "VISUAL_MATRIX_GAMES_INVALID");
  const seeds = uniqueValues(options.seeds ?? DEFAULT_SEEDS, "VISUAL_MATRIX_SEEDS_INVALID");
  const arms = uniqueValues(options.arms ?? DEFAULT_ARMS, "VISUAL_MATRIX_ARMS_INVALID");
  if (seeds.some(seed => !Number.isSafeInteger(seed) || seed < 1 || seed > 9999)) {
    throw matrixError("VISUAL_MATRIX_SEEDS_INVALID");
  }
  for (const gameId of games) {
    if (gameId !== "grid-lab" && gameId !== "signal-sort") throw matrixError("VISUAL_MATRIX_GAMES_INVALID");
    const profile = getGameProfile(gameId);
    if (!profile.fixtures.includes("normal") || !profile.fixtures.some(fixture => fixture !== "normal")) {
      throw matrixError("VISUAL_MATRIX_PROFILE_INVALID", gameId);
    }
  }
  const maxActions = validBudget(options.maxActions ?? DEFAULT_MAX_ACTIONS, 24, "VISUAL_MATRIX_BUDGET_INVALID");
  const maxFrames = validBudget(options.maxFrames ?? DEFAULT_MAX_FRAMES, 200, "VISUAL_MATRIX_BUDGET_INVALID");
  const timeoutMs = validBudget(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 600_000, "VISUAL_MATRIX_BUDGET_INVALID");
  const runs: VisualMatrixRunPlan[] = [];
  for (const gameId of games) {
    const profile = getGameProfile(gameId);
    const defectiveFixture = profile.fixtures.find(fixture => fixture !== "normal")!;
    for (const seed of [...seeds].sort((left, right) => left - right)) {
      const fixture = seed % 2 === 0 ? "normal" : defectiveFixture;
      const orderedArms = seed % 2 === 0 ? [...arms].reverse() : [...arms];
      for (const arm of orderedArms) {
        const run = { gameId, seed, fixture, arm };
        runs.push({
          ordinal: runs.length + 1,
          ...run,
          path: planToPath(run),
          maxActions,
          maxFrames,
          timeoutMs,
        });
      }
    }
  }
  return {
    schemaVersion: "1.0",
    outputDir: options.outputDir,
    games: [...games],
    seeds: [...seeds].sort((left, right) => left - right),
    arms: [...arms],
    maxActions,
    maxFrames,
    timeoutMs,
    runs,
  };
}

export function wilsonInterval(successes: number, total: number): VisualMatrixInterval {
  if (!Number.isSafeInteger(successes) || !Number.isSafeInteger(total) || successes < 0 || total < 0 || successes > total) {
    throw matrixError("VISUAL_MATRIX_COUNT_INVALID");
  }
  if (total === 0) return { successes, total, rate: null, lower: null, upper: null };
  const z = 1.959963984540054;
  const rate = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = (rate + z2 / (2 * total)) / denominator;
  const margin = z * Math.sqrt((rate * (1 - rate)) / total + z2 / (4 * total * total)) / denominator;
  const lower = center - margin;
  const upper = center + margin;
  return {
    successes,
    total,
    rate,
    lower: lower < 1e-12 ? 0 : lower,
    upper: upper > 1 - 1e-12 ? 1 : upper,
  };
}

function nearestRank(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * .95) - 1]!;
}

function countBucket(records: readonly VisualMatrixRunRecord[], predicate: (record: VisualMatrixRunRecord) => boolean): VisualMatrixInterval {
  return wilsonInterval(records.filter(predicate).length, records.length);
}

function sumNullable(values: readonly (number | null)[]): number | null {
  if (values.length === 0 || values.some(value => value === null)) return null;
  return values.reduce<number>((sum, value) => sum + (value as number), 0);
}

function summarizeArm(arm: VisualArm, records: readonly VisualMatrixRunRecord[]): VisualMatrixArmSummary {
  const armRecords = records.filter(record => record.arm === arm);
  const normal = armRecords.filter(record => record.fixture === "normal");
  const defective = armRecords.filter(record => record.fixture !== "normal");
  const destroyed = armRecords.reduce((sum, record) => sum + record.illegalActions, 0);
  const attempts = armRecords.reduce((sum, record) => sum + record.attempts, 0);
  const usage = armRecords.map(record => record.modelUsage);
  const completeUsage = usage.length > 0 && usage.every(item => item !== null);
  const costs = armRecords.map(record => record.cost);
  const knownCosts = costs.filter(cost => cost !== null);
  const priced = costs.length > 0 && costs.every(cost => cost?.estimatedUsd !== null && cost?.estimatedUsd !== undefined);
  return {
    arm,
    runs: armRecords.length,
    qaSuccess: countBucket(armRecords, record => record.fixture === "normal"
      ? record.status === "PASS"
      : record.defectDetected),
    taskCompletion: countBucket(normal, record => record.status === "PASS"),
    defectDetection: countBucket(defective, record => record.defectDetected),
    falsePositive: countBucket(normal, record => record.status === "FAIL"),
    illegalActions: {
      rejected: destroyed,
      attempts,
      rate: attempts === 0 ? null : destroyed / attempts,
    },
    planningLatencyP95Ms: nearestRank(armRecords.flatMap(record => record.p95PlanningLatencyMs === null ? [] : [record.p95PlanningLatencyMs])),
    actionLatencyP95Ms: nearestRank(armRecords.map(record => record.p95ActionLatencyMs)),
    modelCalls: armRecords.reduce((sum, record) => sum + record.modelCalls, 0),
    promptTokens: completeUsage ? sumNullable(usage.map(item => item!.promptTokens)) : null,
    completionTokens: completeUsage ? sumNullable(usage.map(item => item!.completionTokens)) : null,
    totalTokens: completeUsage ? sumNullable(usage.map(item => item!.totalTokens)) : null,
    estimatedUsd: priced ? costs.reduce((sum, cost) => sum + (cost?.estimatedUsd ?? 0), 0) : null,
    costReason: priced ? "PRICED" : arm === "baseline"
      || (knownCosts.some(cost => cost.reason === "LOCAL_HARDWARE_NOT_METERED")
        && !knownCosts.some(cost => cost.reason === "MODEL_PRICING_NOT_CONFIGURED"))
      ? "LOCAL_HARDWARE_NOT_METERED"
      : "MODEL_PRICING_NOT_CONFIGURED",
  };
}

function pairKey(run: Pick<VisualMatrixRunRecord, "gameId" | "seed" | "fixture" | "arm">): string {
  return `${run.gameId}|${run.seed}|${run.fixture}|${run.arm}`;
}

function includedRunKeys(pairs: readonly VisualMatrixPair[]): Set<string> {
  const keys = new Set<string>();
  for (const pair of pairs) {
    if (pair.status !== "valid") continue;
    if (pair.baseline) keys.add(pairKey(pair.baseline));
    if (pair.vlm) keys.add(pairKey(pair.vlm));
  }
  return keys;
}

function summarize(
  runs: readonly VisualMatrixRunRecord[],
  plan: VisualMatrixPlan,
  pairs: readonly VisualMatrixPair[],
): VisualMatrixSummary {
  const included = includedRunKeys(pairs);
  const validRuns = runs.filter(run => included.has(pairKey(run)));
  return {
    schemaVersion: "1.0",
    baseline: summarizeArm("baseline", validRuns),
    vlm: summarizeArm("vlm", validRuns),
    byGame: plan.games.map(gameId => {
      const gameRuns = validRuns.filter(run => run.gameId === gameId);
      return {
        gameId,
        baseline: summarizeArm("baseline", gameRuns),
        vlm: summarizeArm("vlm", gameRuns),
      };
    }),
  };
}

function buildPairs(plan: VisualMatrixPlan, runs: readonly VisualMatrixRunRecord[]): VisualMatrixPair[] {
  const pairs: VisualMatrixPair[] = [];
  for (const gameId of plan.games) {
    const defectiveFixture = getGameProfile(gameId).fixtures.find(fixture => fixture !== "normal")!;
    for (const seed of plan.seeds) {
      const fixture = seed % 2 === 0 ? "normal" : defectiveFixture;
      const baseline = runs.find(run => run.gameId === gameId && run.seed === seed && run.fixture === fixture && run.arm === "baseline") ?? null;
      const vlm = runs.find(run => run.gameId === gameId && run.seed === seed && run.fixture === fixture && run.arm === "vlm") ?? null;
      let status: VisualMatrixPair["status"] = "incomplete";
      let reason: string | null = "PAIR_INCOMPLETE";
      if (baseline && vlm) {
        if (!baseline.initialFrameSha256 || !vlm.initialFrameSha256
          || baseline.initialFrameSha256 !== vlm.initialFrameSha256) {
          status = "invalid";
          reason = "INVALID_PAIR";
        } else {
          status = "valid";
          reason = null;
        }
      }
      pairs.push({ gameId, seed, fixture, baseline, vlm, status, reason });
    }
  }
  return pairs;
}

function recordFromReport(
  plan: VisualMatrixRunPlan,
  profileVersion: string,
  directory: string,
  report: VisualRunReport,
): VisualMatrixRunRecord {
  const defectCode = DEFECT_CODES[plan.gameId];
  const defectDetected = report.status === "FAIL"
    && (report.reason.includes(defectCode) || report.checks.some(check => check.status === "fail" && check.detail.includes(defectCode)));
  return {
    gameId: plan.gameId,
    seed: plan.seed,
    fixture: plan.fixture,
    arm: plan.arm,
    path: plan.path,
    directory,
    profileVersion,
    status: report.status,
    reason: report.reason,
    actions: report.actions,
    attempts: report.attempts ?? report.actions,
    illegalActions: report.illegalActions ?? 0,
    modelCalls: report.modelCalls,
    initialFrameSha256: report.initialFrameSha256 ?? null,
    p95ActionLatencyMs: report.metrics.p95ActionLatencyMs,
    p95PlanningLatencyMs: report.metrics.p95PlanningLatencyMs ?? null,
    modelUsage: report.modelUsage ?? null,
    cost: report.cost ?? null,
    defectDetected,
    elapsedMs: report.elapsedMs,
    maxActions: plan.maxActions,
    maxFrames: plan.maxFrames,
    timeoutMs: plan.timeoutMs,
  };
}

function failureReport(plan: VisualMatrixRunPlan, error: unknown): VisualRunReport {
  const endedAt = Date.now();
  const message = error instanceof Error ? error.message : String(error);
  return VisualRunReportSchema.parse({
    schemaVersion: "1.0",
    taskId: `matrix-${plan.gameId}-${plan.seed}-${plan.arm}`,
    target: `${plan.gameId}:unavailable`,
    startedAt: new Date(endedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    elapsedMs: 0,
    status: "INCONCLUSIVE",
    reason: `VISUAL_MATRIX_RUN_FAILED: ${message}`.slice(0, 2000),
    actions: 0,
    attempts: 0,
    illegalActions: 0,
    modelCalls: 0,
    provider: {
      mode: plan.arm === "baseline" ? "baseline" : "local-model",
      model: plan.arm === "baseline" ? "profile-rule-baseline" : "configured-vision-provider",
    },
    checks: [],
    anomalies: [],
    branches: { branches: [] },
    evidence: {},
    metrics: { perceptionHz: 0, p95ActionLatencyMs: 0, loopProbability: 0, anomalyRecall: null },
    limitations: [],
    gameId: plan.gameId,
    profileVersion: getGameProfile(plan.gameId).version,
    seed: plan.seed,
    fixture: plan.fixture,
    arm: plan.arm,
    layoutSha256: getGameProfile(plan.gameId).seedPlan(plan.seed, plan.fixture).layoutSha256,
  });
}

async function lstatIfPresent(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  await rename(temporary, path);
}

function planConfig(plan: VisualMatrixPlan): StoredMatrix["plan"] {
  return {
    games: plan.games,
    seeds: plan.seeds,
    arms: plan.arms,
    maxActions: plan.maxActions,
    maxFrames: plan.maxFrames,
    timeoutMs: plan.timeoutMs,
  };
}

function assertCompatibleRecord(plan: VisualMatrixRunPlan, record: VisualMatrixRunRecord): void {
  const profile = getGameProfile(plan.gameId);
  if (record.gameId !== plan.gameId || record.seed !== plan.seed || record.fixture !== plan.fixture
    || record.arm !== plan.arm || record.path !== plan.path || record.profileVersion !== profile.version
    || record.maxActions !== plan.maxActions || record.maxFrames !== plan.maxFrames || record.timeoutMs !== plan.timeoutMs) {
    throw matrixError("VISUAL_MATRIX_RESUME_MISMATCH");
  }
}

async function verifiedCompletedRecord(
  plan: VisualMatrixRunPlan,
  record: VisualMatrixRunRecord,
  outputRoot: string,
): Promise<VisualMatrixRunRecord> {
  assertCompatibleRecord(plan, record);
  const directory = resolve(outputRoot, plan.path);
  if (record.directory !== directory) throw matrixError("VISUAL_MATRIX_RESUME_MISMATCH");
  const reportPath = join(directory, "report.json");
  const manifestPath = join(directory, "manifest.json");
  for (const path of [reportPath, manifestPath]) {
    const stat = await lstatIfPresent(path);
    if (!stat?.isFile()) throw matrixError("VISUAL_MATRIX_RESUME_EVIDENCE_MISSING");
  }
  const report = VisualRunReportSchema.parse(JSON.parse(await readFile(reportPath, "utf8")));
  JSON.parse(await readFile(manifestPath, "utf8"));
  if (report.gameId !== plan.gameId || report.seed !== plan.seed || report.fixture !== plan.fixture
    || report.arm !== plan.arm || report.profileVersion !== record.profileVersion) {
    throw matrixError("VISUAL_MATRIX_RESUME_MISMATCH");
  }
  return recordFromReport(plan, record.profileVersion, directory, report);
}

async function readStoredMatrix(outputRoot: string): Promise<StoredMatrix | null> {
  const path = join(outputRoot, "matrix.json");
  const stat = await lstatIfPresent(path);
  if (!stat) return null;
  if (!stat.isFile()) throw matrixError("VISUAL_MATRIX_RESUME_INVALID");
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw matrixError("VISUAL_MATRIX_RESUME_INVALID", error);
  }
  const record = value as Partial<StoredMatrix> | null;
  if (!record || record.schemaVersion !== "1.0" || !Array.isArray(record.runs) || !record.plan) {
    throw matrixError("VISUAL_MATRIX_RESUME_INVALID");
  }
  return record as StoredMatrix;
}

function renderSummary(report: VisualMatrixReport): string {
  const row = (name: string, summary: VisualMatrixArmSummary): string => {
    const interval = (item: VisualMatrixInterval): string => item.total === 0
      ? "n/a (0/0)"
      : `${item.successes}/${item.total} = ${(item.rate! * 100).toFixed(1)}% [${(item.lower! * 100).toFixed(1)}%, ${(item.upper! * 100).toFixed(1)}%]`;
    return `| ${name} | ${interval(summary.qaSuccess)} | ${interval(summary.taskCompletion)} `
      + `| ${interval(summary.defectDetection)} | ${interval(summary.falsePositive)} `
      + `| ${summary.illegalActions.rejected}/${summary.illegalActions.attempts} | ${summary.modelCalls} | `
      + `${summary.estimatedUsd === null ? "null" : summary.estimatedUsd.toFixed(6)} |`;
  };
  const lines = [
    "# Visual A/B Matrix Summary",
    "",
    `- Planned runs: ${report.plannedRuns}; executed: ${report.executedRuns}; resumed: ${report.resumedRuns}`,
    `- Pairs: valid ${report.validPairs}; invalid ${report.invalidPairs}; incomplete ${report.incompletePairs}`,
    "",
    "Rates use Wilson 95% intervals with nearest-rank tails; show exact counts because each group has only six seeds per game.",
    "",
    "| arm | QA success | task completion | defect detection | false positives | illegal actions | model calls | estimated USD |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: |",
    row("baseline", report.summary.baseline),
    row("vlm", report.summary.vlm),
    "",
    "## Per game",
    "",
    "| game | arm | QA success | task completion | defect detection | false positives |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const game of report.summary.byGame) {
    for (const arm of ["baseline", "vlm"] as const) {
      const summary = game[arm];
      const interval = (item: VisualMatrixInterval): string => item.total === 0
        ? "n/a (0/0)"
        : `${item.successes}/${item.total}`;
      lines.push(`| ${game.gameId} | ${arm} | ${interval(summary.qaSuccess)} | ${interval(summary.taskCompletion)} `
        + `| ${interval(summary.defectDetection)} | ${interval(summary.falsePositive)} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function runVisualMatrix(options: VisualMatrixOptions): Promise<VisualMatrixReport> {
  const plan = planVisualMatrix(options);
  const outputRoot = resolve(options.outputDir);
  const existing = await lstatIfPresent(outputRoot);
  let previous: StoredMatrix | null = null;
  if (existing) {
    if (!existing.isDirectory()) throw matrixError("VISUAL_MATRIX_OUTPUT_EXISTS");
    if (options.resume) {
      previous = await readStoredMatrix(outputRoot);
      if (!previous) throw matrixError("VISUAL_MATRIX_RESUME_INVALID");
      const expected = planConfig(plan);
      if (JSON.stringify(previous.plan) !== JSON.stringify(expected)) {
        throw matrixError("VISUAL_MATRIX_RESUME_MISMATCH");
      }
    } else if ((await readdir(outputRoot)).length > 0) {
      throw matrixError("VISUAL_MATRIX_OUTPUT_EXISTS");
    }
  } else {
    await mkdir(outputRoot, { recursive: true });
  }

  const runner = options.episodeRunner ?? runVisualEpisode;
  const existingByKey = new Map<string, VisualMatrixRunRecord>();
  for (const record of previous?.runs ?? []) {
    existingByKey.set(`${record.gameId}|${record.seed}|${record.fixture}|${record.arm}`, record);
  }
  const runs: VisualMatrixRunRecord[] = [];
  const state = (): StoredMatrix => ({
    schemaVersion: "1.0",
    outputDir: outputRoot,
    plan: planConfig(plan),
    runs,
  });
  let executedRuns = 0;
  let resumedRuns = 0;
  let stopped = false;

  for (const runPlan of plan.runs) {
    if (options.signal?.aborted) {
      stopped = true;
      break;
    }
    const key = `${runPlan.gameId}|${runPlan.seed}|${runPlan.fixture}|${runPlan.arm}`;
    const previousRecord = existingByKey.get(key);
    if (options.resume && previousRecord) {
      runs.push(await verifiedCompletedRecord(runPlan, previousRecord, outputRoot));
      resumedRuns += 1;
      continue;
    }
    const directory = resolve(outputRoot, runPlan.path);
    if (await lstatIfPresent(directory)) throw matrixError("VISUAL_MATRIX_RUN_EXISTS");
    const profile = getGameProfile(runPlan.gameId);
    let report: VisualRunReport;
    try {
      report = await runner({
        runId: `matrix-${runPlan.gameId}-${padSeed(runPlan.seed)}-${runPlan.arm}`,
        outputDir: directory,
        profile,
        seedPlan: profile.seedPlan(runPlan.seed, runPlan.fixture),
        arm: runPlan.arm,
        maxActions: runPlan.maxActions,
        maxFrames: runPlan.maxFrames,
        timeoutMs: runPlan.timeoutMs,
        baseUrl: options.baseUrl ?? defaultTargetUrl(runPlan.gameId),
        browserChannel: options.browserChannel,
        headed: options.headed,
        modelProvider: options.provider,
        signal: options.signal,
      });
    } catch (error) {
      report = failureReport(runPlan, error);
    }
    const record = recordFromReport(runPlan, profile.version, directory, report);
    runs.push(record);
    executedRuns += 1;
    await options.onRunComplete?.(report);
    await writeJson(join(outputRoot, "matrix.json"), state());
    if (options.signal?.aborted) {
      stopped = true;
      break;
    }
  }

  const pairs = buildPairs(plan, runs);
  const report: VisualMatrixReport = {
    schemaVersion: "1.0",
    outputDir: outputRoot,
    plannedRuns: plan.runs.length,
    executedRuns,
    resumedRuns,
    validPairs: pairs.filter(pair => pair.status === "valid").length,
    invalidPairs: pairs.filter(pair => pair.status === "invalid").length,
    incompletePairs: pairs.filter(pair => pair.status === "incomplete").length,
    stopped,
    runs,
    pairs,
    summary: summarize(runs, plan, pairs),
  };
  await writeJson(join(outputRoot, "matrix.json"), { ...report, plan: planConfig(plan) });
  await writeJson(join(outputRoot, "summary.json"), {
    ...report.summary,
    plannedRuns: report.plannedRuns,
    executedRuns: report.executedRuns,
    resumedRuns: report.resumedRuns,
    validPairs: report.validPairs,
    invalidPairs: report.invalidPairs,
    incompletePairs: report.incompletePairs,
    stopped: report.stopped,
  });
  await writeFile(join(outputRoot, "summary.md"), renderSummary(report));
  return report;
}
