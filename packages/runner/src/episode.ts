import {
  PlanSchema,
  type EpisodeResult, type Plan, type RecoveryEvent, type Snapshot, type StepRecord,
} from "../../protocol/src/index.ts";
import { GameSession } from "../../sdk-web/src/index.ts";
import { envelope, verifyTransition } from "./oracle.ts";
import type { Planner } from "./policy.ts";
import { RecoveryBudget } from "./recovery.ts";

export interface EpisodeOptions {
  maxActions?: number;
  maxModelCalls?: number;
  maxMs?: number;
  signal?: AbortSignal;
  onStep?: (step: StepRecord) => void | Promise<void>;
  onSubmit?: (action: StepRecord["action"]) => void | Promise<void>;
  onRecovery?: (event: RecoveryEvent) => void;
  recovery?: boolean;
  recoveryLevels?: ("L1" | "L2")[];
  /** 恢复场景：把已提交步骤的 receipts 还原进新 attempt，不重复执行。 */
  resumeSnapshot?: Snapshot;
}
export async function runEpisode(
  session: GameSession, planner: Planner, options: EpisodeOptions = {},
): Promise<EpisodeResult> {
  const initial = session.checkpoint();
  const steps: StepRecord[] = [];
  const history: Plan[] = [];
  const recoveries: RecoveryEvent[] = [];
  const recovery = new RecoveryBudget();
  let blockedCount = 0;
  const started = Date.now();
  let modelCalls = 0;
  let actionNumber = initial.state.tick;
  const maxMs = options.maxMs ?? 120000;
  const maxActions = options.maxActions ?? 40;
  const maxCalls = options.maxModelCalls ?? 40;
  const isModel = planner.provider.mode !== "baseline";
  const enabled = (level: "L1" | "L2") => Boolean(options.recovery)
    && (options.recoveryLevels === undefined || options.recoveryLevels.includes(level));
  const finish = (status: EpisodeResult["status"], error: string | null = null): EpisodeResult => ({
    status, initial, steps, provider: planner.provider, recoveries, modelCalls, error,
  });
  try {
    while (steps.length < maxActions && Date.now() - started < maxMs) {
      if (options.signal?.aborted) return finish("BUDGET_TRUNCATED", "CANCELLED");
      const before = session.inspect();
      const observation = session.observe();
      if (observation.outcome.terminated) return finish("GAME_TERMINATED");
      if (isModel && modelCalls >= maxCalls) return finish("BUDGET_TRUNCATED", "MODEL_CALL_LIMIT");
      if (isModel) modelCalls++;
      const remaining = maxMs - (Date.now() - started);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancel: (() => void) | undefined;
      let plan: Plan;
      try {
        plan = PlanSchema.parse(await Promise.race([
          planner.plan(observation, history, AbortSignal.any([
            AbortSignal.timeout(Math.max(1, remaining)),
            ...(options.signal ? [options.signal] : []),
          ])),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("WALL_CLOCK_LIMIT")), remaining);
          }),
          new Promise<never>((_, reject) => {
            cancel = () => reject(new Error("CANCELLED"));
            if (options.signal?.aborted) cancel();
            else options.signal?.addEventListener("abort", cancel, { once: true });
          }),
        ]));
        if (plan.evidenceStateId !== observation.stateId) throw new Error("MODEL_STALE_EVIDENCE");
      } catch (error) {
        const protocolError = error instanceof Error && (
          error.name === "ZodError" || error instanceof SyntaxError
          || ["MODEL_STALE_EVIDENCE", "MODEL_ACTION_NOT_AVAILABLE", "MODEL_INVALID_ENVELOPE"].includes(error.message));
        const event = enabled("L1") && isModel && protocolError
          ? recovery.request("L1", observation.stateId, "上次动作或协议无效；重新读取当前观测，仅选择 legalActions。") : null;
        if (!event) throw error;
        recoveries.push(event);
        planner.feedback?.(event);
        options.onRecovery?.(event);
        continue;
      } finally {
        clearTimeout(timer);
        if (cancel) options.signal?.removeEventListener("abort", cancel);
      }
      if (Date.now() - started >= maxMs || options.signal?.aborted) return finish("BUDGET_TRUNCATED");
      const action = envelope(plan.action, observation.stateId, ++actionNumber);
      await options.onSubmit?.(action);
      if (options.signal?.aborted) return finish("BUDGET_TRUNCATED", "CANCELLED");
      if (Date.now() - started >= maxMs) return finish("BUDGET_TRUNCATED", "WALL_CLOCK_LIMIT");
      const transition = session.act(action);
      const after = session.inspect();
      const assertions = verifyTransition(before, transition, after);
      const step: StepRecord = { action, before, after, transition, assertions, reason: plan.reason };
      steps.push(step);
      history.push(plan);
      await options.onStep?.(step);
      planner.observeTransition?.(observation, transition, session.observe());
      if (assertions.some(result => !result.passed)) return finish("DEFECT_CONFIRMED");
      if (!transition.accepted) {
        return finish("ENVIRONMENT_FAILURE", transition.reason ?? "ACTION_REJECTED");
      }
      blockedCount = transition.events.some(event => event.type === "blocked") ? blockedCount + 1 : 0;
      if (enabled("L2") && blockedCount >= 2) {
        const event = recovery.request("L2", action.actionId,
          `连续移动受阻：位置(${after.player.x},${after.player.y})，命令${action.command}。检查可见 walls，改换路径或拆分子目标；不得改地图。`);
        if (!event) return finish("BUDGET_TRUNCATED", "PATH_RECOVERY_LIMIT");
        recoveries.push(event);
        planner.feedback?.(event);
        options.onRecovery?.(event);
        blockedCount = 0;
      }
    }
    return finish("BUDGET_TRUNCATED");
  } catch (error) {
    if (options.signal?.aborted) return finish("BUDGET_TRUNCATED", "CANCELLED");
    const safe = error instanceof Error && /^[A-Z][A-Z0-9_: .-]{0,160}$/.test(error.message)
      ? error.message : "MODEL_OR_EXECUTION_ERROR";
    return finish(safe === "WALL_CLOCK_LIMIT" ? "BUDGET_TRUNCATED" : "ENVIRONMENT_FAILURE", safe);
  }
}

export async function runCampaign(
  initial: ReturnType<GameSession["inspect"]>, planner: Planner,
  options: EpisodeOptions & {
    strategyRecovery?: boolean;
    rules?: GameSession["rules"];
    onEpisodeStart?: (session: GameSession, index: number) => Promise<void>;
    onEpisode?: (episode: EpisodeResult, index: number) => Promise<void>;
    onStrategyRecovery?: (event: RecoveryEvent) => void;
  } = {},
): Promise<{ episodes: EpisodeResult[]; strategyEvents: RecoveryEvent[] }> {
  const episodes: EpisodeResult[] = [];
  const strategyEvents: RecoveryEvent[] = [];
  const recovery = new RecoveryBudget();
  const started = Date.now();
  const totalActions = options.maxActions ?? 40;
  const totalCalls = options.maxModelCalls ?? 40;
  const rounds = options.strategyRecovery === false ? 1 : 2;
  for (let round = 0; round < rounds; round++) {
    if (options.signal?.aborted && episodes.length) break;
    const state = structuredClone(initial);
    if (round > 0) state.episodeId = `${initial.episodeId}-round-${round + 1}`;
    const actionsLeft = totalActions - episodes.reduce((sum, item) => sum + item.steps.length, 0);
    const callsLeft = totalCalls - episodes.reduce((sum, item) => sum + item.modelCalls, 0);
    const msLeft = Math.max(0, (options.maxMs ?? 120000) - (Date.now() - started));
    const divisor = rounds - round;
    const session = new GameSession(state, undefined, options.rules);
    // 只在恢复的新 attempt 首轮还原 receipts；后续 L3 轮次仍是独立新状态。
    if (round === 0 && options.resumeSnapshot) session.restore(options.resumeSnapshot);
    await options.onEpisodeStart?.(session, round);
    const result = await runEpisode(session, planner, {
      ...options, recovery: options.recovery ?? true,
      maxActions: Math.ceil(actionsLeft / divisor),
      maxModelCalls: Math.ceil(callsLeft / divisor),
      maxMs: Math.floor(msLeft / divisor),
    });
    episodes.push(result);
    await options.onEpisode?.(result, round);
    if (result.status !== "BUDGET_TRUNCATED" || options.signal?.aborted || round + 1 >= rounds) break;
    if (episodes.reduce((sum, item) => sum + item.steps.length, 0) >= totalActions
      || episodes.reduce((sum, item) => sum + item.modelCalls, 0) >= totalCalls
      || Date.now() - started >= (options.maxMs ?? 120000)) break;
    const evidence = result.steps.at(-1)?.action.actionId ?? result.initial.state.episodeId;
    const recent = result.steps.slice(-3).map(step => ({
      command: step.action.command, position: step.after.player,
      events: step.transition.events.map(item => item.type),
    }));
    const event = recovery.request("L3", evidence,
      `上一轮未完成目标，终止原因${result.error ?? result.status}。实际末段证据：${JSON.stringify(recent)}。新一轮调整路线或子目标；不得改规则、地图。`);
    if (!event) break;
    strategyEvents.push(event);
    planner.feedback?.(event);
    options.onStrategyRecovery?.(event);
  }
  return { episodes, strategyEvents };
}
