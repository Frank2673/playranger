import {
  VisualRunReportSchema,
  SceneReadingSchema,
  type BranchCoverage,
  type EvidenceSink,
  type SceneReading,
  type VisualFrame,
  type VisualModelCallAudit,
  type VisualRunReport,
} from "../../../protocol/src/visual-agent.ts";
import { decodePng } from "./png.ts";
import { readGridLabFrame } from "./grid-lab-perception.ts";
import { InputGuard, type InputDriver } from "./input.ts";
import { LoopDetector, VisualMemory } from "./memory.ts";
import { evaluateRewardOnce, type OracleEvaluation } from "./oracle.ts";
import { GridLabRulePlanner, HierarchicalPlanner, type VisualPlan, type VisualPlanner } from "./planner.ts";
import type { ModelCallAudit } from "../model-client.ts";
import { ModelPlanner, type StructuredProvider } from "./model-policy.ts";
import { VlmPlanner } from "./vlm-planner.ts";
import { createVisualEvidence, writeVisualEvidence } from "./evidence.ts";
import type { AuthorizedVisualAction, GameProfile, SeedPlan, VisualArm } from "./profile.ts";
import type { FrameSampler } from "./frame-source.ts";

export interface VisualRuntimeTarget {
  binding: string;
  sampler: Pick<FrameSampler, "captureFresh" | "assertFresh">;
  input: InputDriver;
  close(): Promise<void>;
}

export interface VisualRuntimeEvidence extends EvidenceSink {
  writeReport?(report: VisualRunReport): Promise<void>;
  finalize?(): Promise<void>;
}

export interface RunVisualAgentOptions {
  target: VisualRuntimeTarget;
  evidence?: VisualRuntimeEvidence;
  task?: string;
  taskId?: string;
  fixture?: "normal" | "duplicate-reward" | "blocked-route";
  provider?: "baseline" | "model";
  modelProvider?: StructuredProvider;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxActions?: number;
  maxFrames?: number;
  now?: () => number;
}

export interface VisualRuntimeResult {
  report: VisualRunReport;
  exitCode: 0 | 1 | 2 | 3;
  readings: SceneReading[];
}

function exitCode(status: VisualRunReport["status"]): 0 | 1 | 2 | 3 {
  return status === "PASS" ? 0 : status === "FAIL" ? 1 : status === "INCONCLUSIVE" ? 2 : 3;
}

function percentile(values: number[], quantile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1)]!;
}

function waitForInputCooldown(remainingMs: number, signal: AbortSignal): Promise<void> {
  if (remainingMs <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error("VISUAL_RUN_CANCELLED"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, remainingMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function branchCoverage(readings: SceneReading[], status: VisualRunReport["status"]): BranchCoverage {
  const branches = new Map<string, BranchCoverage["branches"][number]>();
  for (const reading of readings) {
    if (!reading.ready || reading.fixture === null) continue;
    const id = `${reading.fixture}:${reading.hasKey ? "key" : "no-key"}:coins-${reading.coins ?? "unknown"}`;
    const branch = branches.get(id) ?? {
      id, visits: 0, outcome: "unvisited" as const, frameIds: [],
    };
    branch.visits += 1;
    if (branch.frameIds.length < 200) branch.frameIds.push(reading.frameId);
    branches.set(id, branch);
  }
  return {
    branches: [...branches.values()].slice(0, 200).map(branch => ({
      ...branch,
      outcome: status === "PASS" ? "passed" : status === "FAIL" ? "failed" : "skipped",
    })),
  };
}

export async function runVisualAgent(options: RunVisualAgentOptions): Promise<VisualRuntimeResult> {
  const now = options.now ?? Date.now;
  const startedAtMs = now();
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxActions = options.maxActions ?? 24;
  const maxFrames = options.maxFrames ?? 240;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000
    || !Number.isSafeInteger(maxActions) || maxActions < 1 || maxActions > 24
    || !Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > 1000) {
    throw new Error("VISUAL_RUNTIME_BUDGET_INVALID");
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(new Error("VISUAL_RUN_TIMEOUT")), timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;

  const memory = new VisualMemory();
  const loopDetector = new LoopDetector();
  const guard = new InputGuard({ now });
  const task = options.task ?? "拿到钥匙并验证宝箱只发一次奖励";
  let modelPlanner: ModelPlanner | null = null;
  let planner: VisualPlanner = new GridLabRulePlanner();

  const readings: SceneReading[] = [];
  const latencies: number[] = [];
  const anomalies: VisualRunReport["anomalies"] = [];
  let actions = 0;
  let loopEvents = 0;
  let noActionFrames = 0;
  let inputReadyAt = 0;
  let status: VisualRunReport["status"] = "STOPPED";
  let reason = "VISUAL_RUN_NOT_STARTED";
  let finalEvaluation: OracleEvaluation | undefined;

  const finish = (nextStatus: VisualRunReport["status"], nextReason: string, evaluation?: OracleEvaluation): void => {
    status = nextStatus;
    reason = nextReason.slice(0, 2000);
    finalEvaluation = evaluation;
  };

  try {
    if (options.provider === "model") {
      modelPlanner = new ModelPlanner(options.modelProvider as StructuredProvider, { task });
    }
    planner = new HierarchicalPlanner(modelPlanner ?? new GridLabRulePlanner(), {
      task,
      maxPlans: maxActions + 8,
    });
    while (!signal.aborted && readings.length < maxFrames && now() - startedAtMs <= timeoutMs) {
      await waitForInputCooldown(inputReadyAt - now(), signal);
      const frame: VisualFrame = await options.target.sampler.captureFresh(2000, false, signal);
      options.target.sampler.assertFresh(frame, now());
      await options.evidence?.frame(frame);
      const image = decodePng(frame.png);
      const reading = readGridLabFrame(frame, image);
      readings.push(reading);
      memory.record({
        kind: "frame", atMs: reading.capturedAtMs, frameId: reading.frameId,
        summary: `Screen reading ready=${reading.ready}, player=${JSON.stringify(reading.player)}, tick=${reading.tick}, coins=${reading.coins}, hasKey=${reading.hasKey}.`,
        data: { sceneId: reading.sceneId, ready: reading.ready, player: reading.player, tick: reading.tick, coins: reading.coins, hasKey: reading.hasKey, fixture: reading.fixture },
      });
      for (const anomaly of reading.anomalies) {
        if (anomalies.length < 200) anomalies.push({
          id: `anomaly-${anomalies.length + 1}`, kind: anomaly, atMs: reading.capturedAtMs,
          frameId: reading.frameId, action: reading.ready ? "retry" : "terminate", detail: anomaly,
        });
      }

      const plan = await planner.plan(reading, memory, signal);
      memory.record({
        kind: "result", atMs: now(), frameId: reading.frameId,
        summary: `${plan.subgoalId}: ${plan.reason}`,
        data: { subgoalId: plan.subgoalId, complete: plan.complete, hasAction: plan.action !== null },
      });

      if (plan.action) {
        noActionFrames = 0;
        if (actions >= maxActions) {
          finish("STOPPED", "ACTION_BUDGET_EXHAUSTED");
          break;
        }
        guard.authorize(plan.action, frame, signal, { width: frame.width, height: frame.height });
        const actionStarted = now();
        await options.target.input.dispatch(plan.action, frame, signal);
        const latencyMs = Math.max(0, now() - actionStarted);
        latencies.push(latencyMs);
        actions += 1;
        inputReadyAt = now() + 250;
        await options.evidence?.action({
          sequence: actions, atMs: now(), utc: new Date(now()).toISOString(),
          action: plan.action, frameId: frame.id, subgoalId: plan.subgoalId,
          reason: plan.reason, latencyMs, result: "dispatched",
        });
        memory.record({
          kind: "action", atMs: now(), frameId: frame.id,
          summary: `${plan.subgoalId}: ${plan.reason}`,
          data: { action: plan.action, latencyMs },
        });
        const loop = loopDetector.record(plan.action, reading);
        if (loop.risk !== "none") {
          loopEvents += 1;
          anomalies.push({
            id: `anomaly-${anomalies.length + 1}`, kind: loop.risk === "high" ? "NO_PROGRESS" : "REPEATED_ACTION",
            atMs: now(), frameId: frame.id, action: loop.risk === "high" ? "terminate" : "retry", detail: loop.reason,
          });
        }
        if (loop.risk === "high") {
          finish("STOPPED", `LOOP_DETECTED: ${loop.reason}`);
          break;
        }
        continue;
      }

      noActionFrames += 1;
      if (plan.complete || plan.reason.includes("REWARD_REPEATED")) {
        const evaluation = evaluateRewardOnce(readings);
        if (evaluation.status === "passed") finish("PASS", plan.reason, evaluation);
        else if (evaluation.status === "failed") finish("FAIL", evaluation.checks.find(check => check.status === "fail")?.detail ?? plan.reason, evaluation);
        else finish("INCONCLUSIVE", plan.reason, evaluation);
        break;
      }
      if (plan.reason.includes("BLOCKED_ROUTE") || plan.reason.includes("KEY_CUE_NOT_VISIBLE")) {
        finish("INCONCLUSIVE", plan.reason, evaluateRewardOnce(readings));
        break;
      }
      if (plan.reason.includes("ESCALATION_REQUIRED")) {
        finish("STOPPED", plan.reason, evaluateRewardOnce(readings));
        break;
      }
      if (noActionFrames >= 12) {
        finish("INCONCLUSIVE", `VISUAL_EVIDENCE_STALLED: ${plan.reason}`, evaluateRewardOnce(readings));
        break;
      }
    }
    if (status === "STOPPED" && reason === "VISUAL_RUN_NOT_STARTED") {
      if (signal.aborted) finish("STOPPED", signal.reason instanceof Error ? signal.reason.message : "VISUAL_RUN_CANCELLED");
      else if (readings.length >= maxFrames) finish("INCONCLUSIVE", "FRAME_BUDGET_EXHAUSTED", evaluateRewardOnce(readings));
      else finish("STOPPED", "VISUAL_RUN_TIMEOUT", evaluateRewardOnce(readings));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) finish("STOPPED", signal.reason instanceof Error ? signal.reason.message : "VISUAL_RUN_CANCELLED");
    else if (message.includes("FRAME_STALE") || message.includes("VISUAL_FRAME_STALE")) finish("INCONCLUSIVE", "FRAME_STALE: input was not authorized");
    else if (message.includes("MODEL_") || message.includes("PROVIDER")) finish("INCONCLUSIVE", `MODEL_PROVIDER_FAILURE: ${message}`);
    else if (message.includes("RATE_LIMITED") || message.includes("DUPLICATE") || message.includes("ABORTED")) finish("STOPPED", `INPUT_STOPPED: ${message}`);
    else finish("INCONCLUSIVE", `VISUAL_RUNTIME_ERROR: ${message}`, evaluateRewardOnce(readings));
  } finally {
    clearTimeout(timer);
    await options.target.close();
  }

  const endedAtMs = now();
  const checks = finalEvaluation?.checks ?? evaluateRewardOnce(readings).checks;
  const report = VisualRunReportSchema.parse({
    schemaVersion: "1.0",
    taskId: options.taskId ?? `visual-${startedAtMs}`,
    target: options.target.binding,
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    elapsedMs: Math.max(0, endedAtMs - startedAtMs),
    status,
    reason,
    actions,
    modelCalls: modelPlanner?.accounting.calls ?? 0,
    provider: {
      mode: options.provider === "model" ? "local-model" : "baseline",
      model: options.provider === "model" ? "configured-structured-provider" : "grid-lab-rule-baseline",
    },
    checks,
    anomalies: anomalies.slice(0, 200),
    branches: branchCoverage(readings, status),
    evidence: {},
    metrics: {
      perceptionHz: Math.min(20, readings.length / Math.max(.001, (endedAtMs - startedAtMs) / 1000)),
      p95ActionLatencyMs: percentile(latencies, .95),
      loopProbability: actions === 0 ? 0 : loopEvents / actions,
      anomalyRecall: null,
    },
    limitations: [
      "Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.",
      "OCR and scene recognition are calibrated for the local Grid Lab fixture at 1440x1050 and DPR 1; other games require a new visual profile.",
      "Physical gamepad, native Windows execution, real VLA inference/training, and VM orchestration are not verified by this run.",
    ],
  });
  await options.evidence?.writeReport?.(report);
  await options.evidence?.finalize?.();
  return { report, exitCode: exitCode(report.status), readings };
}

export interface VisualRunOptions {
  runId: string;
  outputDir: string;
  maxActions: number;
  maxFrames: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface VisualProgressUpdate {
  runId: string;
  frame: VisualFrame | null;
  reading: SceneReading | null;
  plan: VisualPlan | null;
  authorizedAction: AuthorizedVisualAction | null;
  oracleChecks: VisualRunReport["checks"] | null;
  phase: "starting" | "capturing" | "planning" | "acting" | "evaluating" | "finished" | "failed";
}

export interface RunVisualEpisodeOptions extends VisualRunOptions {
  profile: GameProfile;
  seedPlan: SeedPlan;
  arm: VisualArm;
  planner?: VisualPlanner;
  onProgress?: (update: VisualProgressUpdate) => void;
  baseUrl?: string;
  browserChannel?: string;
  headed?: boolean;
  modelProvider?: StructuredProvider;
  now?: () => number;
}

function profileBranches(readings: SceneReading[], profile: GameProfile, status: VisualRunReport["status"]): BranchCoverage {
  const branches = new Map<string, BranchCoverage["branches"][number]>();
  for (const reading of readings) {
    if (!reading.ready) continue;
    const id = profile.describeBranch(reading).slice(0, 120);
    const branch = branches.get(id) ?? { id, visits: 0, outcome: "unvisited" as const, frameIds: [] };
    branch.visits += 1;
    if (branch.frameIds.length < 200) branch.frameIds.push(reading.frameId);
    branches.set(id, branch);
  }
  return {
    branches: [...branches.values()].slice(0, 200).map(branch => ({
      ...branch,
      outcome: status === "PASS" ? "passed" : status === "FAIL" ? "failed" : "skipped",
    })),
  };
}

export async function runVisualEpisode(options: RunVisualEpisodeOptions): Promise<VisualRunReport> {
  const now = options.now ?? Date.now;
  const startedAtMs = now();
  const { maxActions, maxFrames, timeoutMs, profile, seedPlan } = options;
  if (!options.runId || options.runId.length > 120) throw new Error("VISUAL_RUN_ID_INVALID");
  if (seedPlan.gameId !== profile.id || seedPlan.profileVersion !== profile.version
    || !profile.fixtures.includes(seedPlan.fixture)) throw new Error("VISUAL_PROFILE_SEED_MISMATCH");
  if (!Number.isSafeInteger(maxActions) || maxActions < 1 || maxActions > 24
    || !Number.isSafeInteger(maxFrames) || maxFrames < 1 || maxFrames > 200
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new Error("VISUAL_RUNTIME_BUDGET_INVALID");
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(new Error("VISUAL_RUN_TIMEOUT")), timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;
  const evidence = await writeVisualEvidence({
    outputDir: options.outputDir,
    profile,
    seedPlan,
    arm: options.arm,
  });
  const memory = new VisualMemory();
  const loopDetector = new LoopDetector();
  const guard = new InputGuard({ now });
  const readings: SceneReading[] = [];
  const latencies: number[] = [];
  const planningLatencies: number[] = [];
  const anomalies: VisualRunReport["anomalies"] = [];
  let target: VisualRuntimeTarget | undefined;
  let planner: VisualPlanner;
  let plannerVlm: VlmPlanner | undefined;
  let plannerModel: ModelPlanner | undefined;
  let actions = 0;
  let attempts = 0;
  let illegalActions = 0;
  let loopEvents = 0;
  let noActionFrames = 0;
  let initialFrameSha256: string | undefined;
  let status: VisualRunReport["status"] = "STOPPED";
  let reason = "VISUAL_RUN_NOT_STARTED";
  let finalEvaluation: OracleEvaluation | undefined;
  let currentFrame: VisualFrame | null = null;
  let currentReading: SceneReading | null = null;
  let currentPlan: VisualPlan | null = null;
  let currentAuthorizedAction: AuthorizedVisualAction | null = null;
  let inputReadyAt = 0;

  const progress = async (phase: VisualProgressUpdate["phase"]): Promise<void> => {
    await options.onProgress?.({
      runId: options.runId,
      phase,
      frame: currentFrame,
      reading: currentReading,
      plan: currentPlan,
      authorizedAction: currentAuthorizedAction,
      oracleChecks: finalEvaluation?.checks ?? null,
    });
  };
  const finish = (nextStatus: VisualRunReport["status"], nextReason: string, evaluation?: OracleEvaluation): void => {
    status = nextStatus;
    reason = nextReason.slice(0, 2000);
    finalEvaluation = evaluation;
  };
  const evaluate = (): OracleEvaluation => profile.evaluate(readings, seedPlan);
  const auditFinishReasons = new Set(["stop", "length", "content_filter", "tool_calls"]);
  const recordModelCall = async (event: ModelCallAudit): Promise<void> => {
    const audit: VisualModelCallAudit = {
      ...event,
      finishReason: event.finishReason && auditFinishReasons.has(event.finishReason)
        ? event.finishReason as VisualModelCallAudit["finishReason"]
        : null,
    };
    await evidence.modelCall(audit);
  };

  try {
    await progress("starting");
    let delegate = options.planner;
    if (!delegate) {
      if (options.arm === "baseline") {
        delegate = profile.createRulePlanner();
      } else if (options.modelProvider) {
        plannerVlm = new VlmPlanner(options.modelProvider, {
          task: profile.task,
          subgoals: profile.createSubgoals(),
          onAudit: recordModelCall,
        });
        delegate = plannerVlm;
      }
    }
    if (!delegate) throw new Error("MODEL_PROVIDER_UNAVAILABLE");
    if (delegate instanceof VlmPlanner) plannerVlm ??= delegate;
    if (delegate instanceof ModelPlanner) plannerModel ??= delegate;
    planner = new HierarchicalPlanner(delegate, { subgoals: profile.createSubgoals(), maxPlans: maxActions + 8 });
    target = await profile.openTarget({
      baseUrl: options.baseUrl ?? "http://127.0.0.1:5173",
      seedPlan,
      signal,
      browserChannel: options.browserChannel,
      headed: options.headed,
    });
    while (!signal.aborted && readings.length < maxFrames && now() - startedAtMs <= timeoutMs) {
      await waitForInputCooldown(inputReadyAt - now(), signal);
      await progress("capturing");
      const frame = await target.sampler.captureFresh(2000, false, signal);
      target.sampler.assertFresh(frame, now());
      currentFrame = frame;
      initialFrameSha256 ??= frame.sha256;
      await evidence.frame(frame);
      const reading = SceneReadingSchema.parse(profile.readFrame(frame, decodePng(frame.png)));
      currentReading = reading;
      readings.push(reading);
      memory.record({
        kind: "frame", atMs: reading.capturedAtMs, frameId: reading.frameId,
        summary: `Screen reading ready=${reading.ready}, player=${JSON.stringify(reading.player)}, tick=${reading.tick}, coins=${reading.coins}, hasKey=${reading.hasKey}.`,
        data: {
          sceneId: reading.sceneId, ready: reading.ready, player: reading.player, tick: reading.tick,
          coins: reading.coins, hasKey: reading.hasKey, round: reading.round, signal: reading.signal,
          selected: reading.selected, resolved: reading.resolved,
        },
      });
      for (const anomaly of reading.anomalies) {
        if (anomalies.length >= 200) break;
        anomalies.push({
          id: `anomaly-${anomalies.length + 1}`, kind: anomaly, atMs: reading.capturedAtMs,
          frameId: reading.frameId, action: reading.ready ? "retry" : "terminate", detail: anomaly,
        });
      }

      await progress("planning");
      const planningStarted = now();
      const plan = await planner.plan(reading, memory, signal, frame);
      planningLatencies.push(Math.max(0, now() - planningStarted));
      currentPlan = plan;
      memory.record({
        kind: "result", atMs: now(), frameId: reading.frameId,
        summary: `${plan.subgoalId}: ${plan.reason}`,
        data: { subgoalId: plan.subgoalId, complete: plan.complete, hasAction: plan.action !== null },
      });
      if (plan.action) {
        attempts += 1;
        noActionFrames = 0;
        if (actions >= maxActions) {
          finish("STOPPED", "ACTION_BUDGET_EXHAUSTED");
          break;
        }
        let authorized: AuthorizedVisualAction;
        try {
          authorized = profile.authorizeAction(plan.action, reading);
          guard.authorize(authorized.action, frame, signal, profile.viewport);
        } catch (error) {
          illegalActions += 1;
          const detail = error instanceof Error ? error.message : String(error);
          const stoppedReason = detail.startsWith("ILLEGAL_VISUAL_ACTION") ? detail : `ILLEGAL_VISUAL_ACTION: ${detail}`;
          await evidence.action({
            sequence: attempts, atMs: now(), action: plan.action, rawAction: plan.action,
            authorizedAction: null, controlId: null, frameId: frame.id, subgoalId: plan.subgoalId,
            reason: plan.reason, result: "rejected", rejection: stoppedReason,
          });
          finish("INCONCLUSIVE", stoppedReason, evaluate());
          break;
        }
        currentAuthorizedAction = authorized;
        await progress("acting");
        const actionStarted = now();
        await target.input.dispatch(authorized.action, frame, signal);
        const latencyMs = Math.max(0, now() - actionStarted);
        latencies.push(latencyMs);
        actions += 1;
        inputReadyAt = now() + 250;
        await evidence.action({
          sequence: attempts, atMs: now(), action: authorized.action, rawAction: plan.action,
          authorizedAction: authorized.action, controlId: authorized.controlId ?? null,
          frameId: frame.id, subgoalId: plan.subgoalId, reason: plan.reason,
          latencyMs, result: "dispatched",
        });
        memory.record({
          kind: "action", atMs: now(), frameId: frame.id,
          summary: `${plan.subgoalId}: ${plan.reason}`,
          data: { rawAction: plan.action, authorizedAction: authorized.action, controlId: authorized.controlId ?? null, latencyMs },
        });
        const loop = loopDetector.record(authorized.action, reading);
        if (loop.risk !== "none") {
          loopEvents += 1;
          anomalies.push({
            id: `anomaly-${anomalies.length + 1}`, kind: loop.risk === "high" ? "NO_PROGRESS" : "REPEATED_ACTION",
            atMs: now(), frameId: frame.id, action: loop.risk === "high" ? "terminate" : "retry", detail: loop.reason,
          });
        }
        if (loop.risk === "high") {
          finish("STOPPED", `LOOP_DETECTED: ${loop.reason}`, evaluate());
          break;
        }
        continue;
      }

      noActionFrames += 1;
      if (plan.complete || plan.reason.includes("REWARD_REPEATED")) {
        await progress("evaluating");
        const evaluation = evaluate();
        if (evaluation.status === "passed") finish("PASS", plan.reason, evaluation);
        else if (evaluation.status === "failed") finish("FAIL", evaluation.checks.find(check => check.status === "fail")?.detail ?? plan.reason, evaluation);
        else finish("INCONCLUSIVE", plan.reason, evaluation);
        break;
      }
      if (plan.reason.includes("BLOCKED_ROUTE") || plan.reason.includes("KEY_CUE_NOT_VISIBLE")) {
        finish("INCONCLUSIVE", plan.reason, evaluate());
        break;
      }
      if (plan.reason.includes("ESCALATION_REQUIRED")) {
        finish("STOPPED", plan.reason, evaluate());
        break;
      }
      if (noActionFrames >= 12) {
        finish("INCONCLUSIVE", `VISUAL_EVIDENCE_STALLED: ${plan.reason}`, evaluate());
        break;
      }
    }
    if (status === "STOPPED" && reason === "VISUAL_RUN_NOT_STARTED") {
      if (signal.aborted) finish("STOPPED", signal.reason instanceof Error ? signal.reason.message : "VISUAL_RUN_CANCELLED", evaluate());
      else if (readings.length >= maxFrames) finish("INCONCLUSIVE", "FRAME_BUDGET_EXHAUSTED", evaluate());
      else finish("STOPPED", "VISUAL_RUN_TIMEOUT", evaluate());
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) finish("STOPPED", signal.reason instanceof Error ? signal.reason.message : "VISUAL_RUN_CANCELLED", evaluate());
    else if (message.includes("FRAME_STALE") || message.includes("VISUAL_FRAME_STALE")) finish("INCONCLUSIVE", "FRAME_STALE: input was not authorized", evaluate());
    else if (message.includes("MODEL_") || message.includes("PROVIDER")) finish("INCONCLUSIVE", `MODEL_PROVIDER_FAILURE: ${message}`, evaluate());
    else if (message.includes("RATE_LIMITED") || message.includes("DUPLICATE") || message.includes("ABORTED")) finish("STOPPED", `INPUT_STOPPED: ${message}`, evaluate());
    else finish("INCONCLUSIVE", `VISUAL_RUNTIME_ERROR: ${message}`, evaluate());
    await progress("failed");
  } finally {
    clearTimeout(timer);
    await target?.close();
  }

  const endedAtMs = now();
  const checks = finalEvaluation?.checks ?? evaluate().checks;
  const usage = plannerVlm?.usage;
  const modelUsage = usage ? {
    calls: usage.calls,
    successes: usage.successes,
    failures: usage.failures,
    timeouts: usage.timeouts,
    aborts: usage.aborts,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    planningLatencyP95Ms: usage.planningLatencyP95Ms,
  } : undefined;
  const providerMode = options.arm === "baseline"
    ? "baseline"
    : options.modelProvider?.provider?.mode ?? "local-model";
  const providerModel = (options.arm === "baseline"
    ? "profile-rule-baseline"
    : options.modelProvider?.provider?.model ?? (plannerVlm ? "configured-vision-provider" : "injected-planner")).slice(0, 120);
  const report = VisualRunReportSchema.parse({
    schemaVersion: "1.0",
    taskId: options.runId,
    target: target?.binding ?? `${profile.id}:unavailable`,
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    elapsedMs: Math.max(0, endedAtMs - startedAtMs),
    status,
    reason,
    actions,
    attempts,
    illegalActions,
    modelCalls: plannerVlm?.accounting.calls ?? plannerModel?.accounting.calls ?? 0,
    provider: {
      mode: providerMode,
      model: providerModel,
    },
    checks,
    anomalies: anomalies.slice(0, 200),
    branches: profileBranches(readings, profile, status),
    evidence: {},
    metrics: {
      perceptionHz: Math.min(20, readings.length / Math.max(.001, (endedAtMs - startedAtMs) / 1000)),
      p95ActionLatencyMs: percentile(latencies, .95),
      ...(planningLatencies.length > 0 ? { p95PlanningLatencyMs: percentile(planningLatencies, .95) } : {}),
      loopProbability: actions === 0 ? 0 : loopEvents / actions,
      anomalyRecall: null,
    },
    ...(modelUsage ? { modelUsage } : {}),
    ...(usage ? { cost: { estimatedUsd: usage.estimatedUsd, reason: usage.costReason } } : {}),
    limitations: [
      "Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.",
      ...profile.limitations,
    ].slice(0, 50),
    gameId: profile.id,
    profileVersion: profile.version,
    seed: seedPlan.seed,
    fixture: seedPlan.fixture,
    arm: options.arm,
    initialFrameSha256,
    layoutSha256: seedPlan.layoutSha256,
  });
  await evidence.writeReport(report);
  await evidence.finalize();
  await progress("finished");
  return report;
}
