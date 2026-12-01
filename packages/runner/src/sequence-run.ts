import { DEFAULT_VIEWPORT, WebGlAdapter } from "./webgl-adapter.ts";
import {
  discreteDigest, discreteProjection, sampleObservation, type Repro, type ReproStep, type UiRunStepInput,
} from "./repro.ts";
import { actAndSettle, sleep, waitUntilReady } from "./repro-replay.ts";

/**
 * 执行任意步骤序列（D6）。
 *
 * 与 `replay` 的区别：replay 要对着已录制的哈希逐步比对；这里没有哈希可对，
 * 只负责「跑完并给出终态」——最小化做删除/压缩候选时需要它。
 */

export interface SequenceRun {
  finalProjection: unknown;
  finalDigest: string;
  /** 每步的离散投影（供「目标是否在过程中达成过」判定，不只看终态）。 */
  projections: unknown[];
  /** 本次真实执行产生的步骤记录，可直接交给 `draftFromUiRun` 重录。 */
  steps: UiRunStepInput[];
  readyMs: number | null;
  elapsedMs: number;
}

export interface SequenceOptions {
  /** 覆盖记录里的 prepareMs（用于压缩等待实验）。 */
  prepareMs?: number;
  /** 单步结算预算下限（毫秒）。默认 8000，避免把"没结算"当成"没状态"。 */
  minSettleBudgetMs?: number;
}

export async function executeSequence(
  repro: Repro, steps: readonly ReproStep[], options: SequenceOptions = {},
): Promise<SequenceRun> {
  const url = repro.target.url;
  if (url === null) throw new Error("REPRO_INVALID target.url 缺失");
  const startedAt = Date.now();
  const adapter = await WebGlAdapter.open(url, repro.target.viewport ?? DEFAULT_VIEWPORT);
  const recorded: UiRunStepInput[] = [];
  const projections: unknown[] = [];
  try {
    const readyMs = await waitUntilReady(adapter);
    if (readyMs === null) {
      return {
        finalProjection: null, finalDigest: "", projections, steps: recorded,
        readyMs, elapsedMs: Date.now() - startedAt,
      };
    }
    const prepare = options.prepareMs ?? repro.timing.prepareMs ?? 0;
    if (prepare > 0) await sleep(prepare);
    const minBudget = options.minSettleBudgetMs ?? 8000;
    let last: unknown = null;
    for (const step of steps) {
      if (step.action.channel !== "ui") {
        throw new Error("REPRO_INVALID 当前只支持 ui 通道执行；grid 通道请用 replay --case");
      }
      const stepStartedAt = Date.now();
      await actAndSettle(
        adapter, step.action.action, Math.max(step.waitMs + 5000, minBudget),
      );
      // D4：与录制/重放共用同一采样口径，不留下"等第一次变化"的第二套语义。
      const observation = (await sampleObservation(() => adapter.observe<Record<string, unknown>>())).value;
      last = observation;
      projections.push(discreteProjection(observation));
      recorded.push({
        action: step.action.action,
        waitMs: Date.now() - stepStartedAt,
        state: observation,
      });
    }
    return {
      finalProjection: last,
      finalDigest: last === null ? "" : discreteDigest(last),
      projections,
      steps: recorded,
      readyMs,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    await adapter.close();
  }
}
