import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_VIEWPORT, WebGlAdapter } from "./webgl-adapter.ts";
import {
  assertSamplingCompatible, discreteDigest, playerPosition, positionDelta, projectObservation,
  parseRepro, sampleObservation, SAMPLE_STABLE_COUNT, type Repro, type SampleDiagnostic,
} from "./repro.ts";
import { runsRoot } from "./paths.ts";

/**
 * 复现驱动重放（T2.1 / D3，2026-11-10；D4 采样口径 0.2）。
 *
 * 判据只有一条：**逐步比对录制时的状态摘要**。
 * 重放不做「看起来一样」的判断，也不把「这次没再出现」说成「已修复」。
 */

/** R4：与巡检基线同一套三态语义，外加两种"不能下结论"的状态。 */
export type ReplayState = "same" | "introduced" | "persistent" | "notObserved" | "insufficient";

export interface ReplayVerdict {
  executed: number;
  total: number;
  /** 录制值与重放值一致（或录制值为 null 而跳过）的步数。 */
  matched: number;
  divergenceIndex: number | null;
  state: ReplayState;
  detail: string;
}

/**
 * 纯判定：不接触浏览器，便于单测。
 *
 * - 录制值 `null` = 当时没记哈希，跳过该步（不参与一致/分叉判断）；
 * - 执行步数不足 = `insufficient`（缺覆盖不能当零回归）；
 * - 分叉 + 录制期望 PASSED = `introduced`（回归）；
 * - 分叉 + 录制期望缺陷 = `persistent`（缺陷仍在）；
 * - 全一致 + 录制期望缺陷 = `notObserved`（这次没重现，不等于修复）。
 */
export function judgeReplay(repro: Repro, observed: readonly (string | null)[]): ReplayVerdict {
  const total = repro.steps.length;
  const executed = Math.min(observed.length, total);
  let matched = 0;
  let divergenceIndex: number | null = null;
  let comparable = 0;
  for (let index = 0; index < executed; index++) {
    const expected = repro.steps[index]?.stateHash ?? null;
    if (expected === null) continue;
    comparable += 1;
    const actual = observed[index] ?? null;
    if (actual === expected) {
      matched += 1;
    } else if (divergenceIndex === null) {
      divergenceIndex = index;
    }
  }

  if (executed < total) {
    return {
      executed, total, matched, divergenceIndex, state: "insufficient",
      detail: `只执行了 ${executed}/${total} 步；未执行的部分不能算作通过。`,
    };
  }
  if (comparable === 0) {
    return {
      executed, total, matched, divergenceIndex, state: "insufficient",
      detail: "录制里没有任何状态摘要，无法对账（请用 --record 重新录制）。",
    };
  }
  const expectsPass = repro.expected.outcome === "PASSED";
  if (divergenceIndex === null) {
    return expectsPass
      ? { executed, total, matched, divergenceIndex, state: "same", detail: `全部 ${comparable} 个可比步骤一致。` }
      : {
        executed, total, matched, divergenceIndex, state: "notObserved",
        detail: "录制时是缺陷，这次全部一致——说明本次没有重现，不等于已修复。",
      };
  }
  const step = divergenceIndex + 1;
  return expectsPass
    ? {
      executed, total, matched, divergenceIndex, state: "introduced",
      detail: `第 ${step} 步起与录制不一致：录制期望通过，实际已偏离（回归）。`,
    }
    : {
      executed, total, matched, divergenceIndex, state: "persistent",
      detail: `第 ${step} 步起与录制不一致：录制时的缺陷仍然存在。`,
    };
}

const SETTLED = new Set(["arrived", "timeout", "target_missing", "stopped"]);

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 就绪探针：等「玩家已落地 + 可用动作非空」再开始。
 *
 * 只等 `legalActions` 是不够的（实测 8ms 就返回，关卡其实还在加载，
 * 玩家仍在下落 → 第一个动作发出时拾取判定不成立）。落地才是"可操作"的真实信号。
 */
export async function waitUntilReady(adapter: WebGlAdapter, timeoutMs = 60000): Promise<number | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const observation = await adapter.observe<{
      legalActions?: string[];
      player?: { grounded?: boolean } | null;
    }>();
    const actionable = Array.isArray(observation.legalActions) && observation.legalActions.length > 0;
    const grounded = observation.player?.grounded === true;
    if (actionable && grounded) return Date.now() - started;
    await sleep(250);
  }
  return null;
}

interface ReplayObservation {
  actionId?: string;
  status?: string;
  [key: string]: unknown;
}

async function readBounded(path: string): Promise<string> {
  if ((await stat(path)).size > 8_000_000) throw new Error("ARTIFACT_TOO_LARGE");
  return readFile(path, "utf8");
}

/** 等动作结算后再取观测：与录制侧同一判据，否则哈希天生对不上。 */
export async function actAndSettle(
  adapter: WebGlAdapter,
  action: { type: string; target?: string; ticks?: number; actionId: string },
  timeoutMs: number,
): Promise<ReplayObservation> {
  await adapter.act(action);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const observation = await adapter.observe<ReplayObservation>();
    if (observation.actionId === action.actionId
      && SETTLED.has(String(observation.status ?? ""))) {
      return observation;
    }
  }
  return adapter.observe<ReplayObservation>();
}

export interface ReproReplayResult {
  directory: string;
  reproId: string;
  state: ReplayState;
  verdict: ReplayVerdict;
  hashes: (string | null)[];
  /** 最后一次成功观测的投影（离散 + 位置）；用于"目标是否达成"的判定。 */
  finalProjection: unknown;
  /** 每步采样诊断：grounded 只在这里出现，绝不进哈希。 */
  sampleDiagnostics: SampleDiagnostic[];
}

export async function runReproReplay(
  reproPath: string, root: string, runsDir?: string,
): Promise<ReproReplayResult> {
  const repro = parseRepro(JSON.parse(await readBounded(reproPath)));
  return runReproReplayRecord(repro, root, runsDir);
}

/** 直接对一份已解析的记录重放（最小化用它做逐轮验证，省一次读写）。 */
export async function runReproReplayRecord(
  repro: Repro, root: string, runsDir?: string,
): Promise<ReproReplayResult> {
  // D4：0.1 旧采样口径的记录不得用 0.2 的采样函数对账；静默混比正是幻觉源。
  assertSamplingCompatible(repro);
  if (repro.target.platform !== "webgl") {
    throw new Error("REPRO_INVALID 当前只支持 webgl 目标的重放");
  }
  const url = repro.target.url;
  if (url === null) throw new Error("REPRO_INVALID target.url 缺失");

  const directory = join(runsRoot(root, runsDir), `repro-replay-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  const adapter = await WebGlAdapter.open(url, repro.target.viewport ?? DEFAULT_VIEWPORT);
  const hashes: (string | null)[] = [];
  const projections: unknown[] = [];
  const positions: ({ x: number; y: number; z: number } | null)[] = [];
  const sampleDiagnostics: SampleDiagnostic[] = [];
  let readyMs: number | null = 0;
  try {
    readyMs = await waitUntilReady(adapter);
    if (readyMs !== null) {
      const prepare = repro.timing.prepareMs ?? 0;
      if (prepare > 0) await sleep(prepare);
      for (const step of repro.steps) {
        if (step.action.channel !== "ui") {
          throw new Error("REPRO_INVALID 当前只支持 ui 通道重放；grid 通道请用 replay --case");
        }
        const action = step.action.action;
        // 与录制侧共用同一 sampleObservation：先等动作结算，再收敛到静止态。
        // 旧实现「等第一次变化」把采样点钉在拾取提交的过渡态上，分叉点逐轮后移。
        const waitBudget = Math.max(25000, step.waitMs + 5000);
        await actAndSettle(adapter, action, waitBudget);
        const sample = await sampleObservation(() => adapter.observe<ReplayObservation>());
        const observation = sample.value;
        sampleDiagnostics.push(sample.diagnostic);
        hashes.push(discreteDigest(observation));
        projections.push(projectObservation(observation));
        positions.push(playerPosition(observation));
      }
    }
  } finally {
    await adapter.close();
  }

  // 没就绪 = 覆盖不足，明确判 insufficient，绝不把"没跑"说成"通过"。
  const verdict = readyMs === null
    ? {
      executed: 0, total: repro.steps.length, matched: 0, divergenceIndex: null,
      state: "insufficient" as ReplayState,
      detail: "等待就绪超时（legalActions 一直为空），未执行任何步骤。",
    }
    : judgeReplay(repro, hashes);
  const divergence = verdict.divergenceIndex === null ? null : {
    step: verdict.divergenceIndex + 1,
    expectedHash: repro.steps[verdict.divergenceIndex]?.stateHash ?? null,
    actualHash: hashes[verdict.divergenceIndex] ?? null,
    // 分叉时把「重放侧的状态投影」带出来，用户才能看出差在哪，而不是只看到一个哈希。
    observed: JSON.stringify(projections[verdict.divergenceIndex] ?? null).slice(0, 4000),
  };
  // 位置只上报偏移，不参与分叉判定：连续量会抖动，用它会制造假回归。
  const positionReport = repro.steps.map((step, index) => {
    const recorded = step.position ?? null;
    const observed = positions[index] ?? null;
    return {
      step: index + 1,
      deltaMeters: positionDelta(recorded, observed),
      recorded,
      observed,
    };
  });
  const maxPositionDelta = positionReport
    .map(item => item.deltaMeters)
    .filter((value): value is number => value !== null)
    .reduce<number | null>((max, value) => (max === null ? value : Math.max(max, value)), null);

  await writeFile(join(directory, "verdict.json"), JSON.stringify({
    reproId: repro.id,
    url,
    readyMs,
    state: verdict.state,
    executed: verdict.executed,
    total: verdict.total,
    matched: verdict.matched,
    divergenceIndex: verdict.divergenceIndex,
    divergence,
    detail: verdict.detail,
    hashes,
    expectedHashes: repro.steps.map(step => step.stateHash),
    positionReport,
    maxPositionDelta,
    sampling: {
      protocolVersion: repro.protocolVersion,
      stableCount: SAMPLE_STABLE_COUNT,
      // grounded 只作诊断，绝不参与状态哈希。
      diagnostics: sampleDiagnostics,
      degradedSteps: sampleDiagnostics.filter(item => !item.settled).length,
    },
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Repro replay",
    "",
    `- repro: ${repro.id}`,
    `- url: ${url}`,
    `- steps: ${verdict.executed}/${verdict.total}, matched: ${verdict.matched}`,
    `- divergence: ${verdict.divergenceIndex === null ? "(none)" : `step ${verdict.divergenceIndex + 1}`}`,
    `- state: **${verdict.state}**`,
    `- ${verdict.detail}`,
    "",
    "## 结论边界",
    "",
    "- 一致只证明「本构建上行为与录制一致」，不证明玩法正确。",
    "- `notObserved` 表示这次没重现，**不等于已修复**；需要独立复测或缺陷路径断言才能下修复结论。",
    "- `insufficient` 表示覆盖不足（步数不够 / 没有可对账的哈希），不得当作回归通过。",
    "- 采样诊断 `sampling.diagnostics[].grounded` 只用于判定收敛、不参与状态哈希；`settled=false` 为降级采样，该步证据强度不足。",
  ].join("\n"));

  return {
    directory, reproId: repro.id, state: verdict.state, verdict, hashes,
    finalProjection: projections.length > 0 ? projections[projections.length - 1] : null,
    sampleDiagnostics,
  };
}
