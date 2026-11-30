import type { Observation, Plan } from "../../protocol/src/index.ts";
import { BaselinePlanner, type Planner } from "./policy.ts";

/**
 * 合成策略族（2026-11-12 调参 harness）。
 *
 * 用途：在没有真实模型的情况下，用**确定性**策略触发 L1/L2 恢复路径，
 * 让「恢复层级是否被触发、触发后是否还能完成探索」可复算。
 * 它们不是 AI：provider.model 明确写 synthetic，报告不得当作模型成绩。
 */

/** 线性同余：同一 seed 必得同一序列。 */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export class NoisyPlanner implements Planner {
  readonly provider = { mode: "local-model" as const, model: "synthetic-noisy (not AI)" };
  private readonly next: () => number;
  constructor(seed = 20261112) { this.next = lcg(seed); }
  async plan(observation: Observation): Promise<Plan> {
    const legal = observation.legalActions;
    const index = Math.min(legal.length - 1, Math.floor(this.next() * legal.length));
    return {
      action: legal[index]!,
      reason: "合成策略：按种子随机选择合法动作（不是模型）。",
      evidenceStateId: observation.stateId,
    };
  }
}

/** 第一次规划故意给过期证据，用于验证 L1 协议重试。 */
export class ProtocolSlipPlanner implements Planner {
  readonly provider = { mode: "local-model" as const, model: "synthetic-protocol-slip (not AI)" };
  private inner: NoisyPlanner;
  private slipped = false;
  constructor(seed = 20261112) { this.inner = new NoisyPlanner(seed); }
  async plan(observation: Observation): Promise<Plan> {
    if (!this.slipped) {
      this.slipped = true;
      throw new Error("MODEL_STALE_EVIDENCE");
    }
    return this.inner.plan(observation);
  }
}

/** 先主动撞同一面墙两次（触发 L2 路径反馈），之后改走规则基线。 */
export class WallBumpPlanner implements Planner {
  readonly provider = { mode: "local-model" as const, model: "synthetic-wall-bump (not AI)" };
  private readonly fallback = new BaselinePlanner();
  private bumps = 0;
  async plan(observation: Observation): Promise<Plan> {
    if (this.bumps >= 2 || observation.walls.length === 0) return this.fallback.plan(observation);
    const nearest = observation.walls.reduce((best, wall) => {
      const distance = Math.abs(wall.x - observation.player.x) + Math.abs(wall.y - observation.player.y);
      return distance < best.distance ? { wall, distance } : best;
    }, { wall: observation.walls[0]!, distance: Number.POSITIVE_INFINITY }).wall;
    const moves = [
      ["move_east", { x: 1, y: 0 }], ["move_west", { x: -1, y: 0 }],
      ["move_south", { x: 0, y: 1 }], ["move_north", { x: 0, y: -1 }],
    ] as const;
    const into = moves.find(([, delta]) =>
      observation.player.x + delta.x === nearest.x && observation.player.y + delta.y === nearest.y);
    if (into) {
      this.bumps++;
      return {
        action: { command: into[0], targetId: null, durationTicks: 1 },
        reason: "合成策略：主动走向已知墙体以触发连续受阻。",
        evidenceStateId: observation.stateId,
      };
    }
    const legal = new Set(observation.legalActions.map(action => action.command));
    const step = moves
      .filter(([command]) => legal.has(command))
      .map(([command, delta]) => ({
        command, distance: Math.abs(observation.player.x + delta.x - nearest.x)
          + Math.abs(observation.player.y + delta.y - nearest.y),
      }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!step) return this.fallback.plan(observation);
    return {
      action: { command: step.command, targetId: null, durationTicks: 1 },
      reason: "合成策略：靠近最近墙体，准备触发受阻。",
      evidenceStateId: observation.stateId,
    };
  }
}

export type TuningPolicy = "baseline" | "noisy" | "protocol-slip" | "wall-bump";

/** 默认策略族顺序（报告与行序都按它，保证可复算）。 */
export const tuningPolicies: TuningPolicy[] = ["baseline", "noisy", "protocol-slip", "wall-bump"];

export function createPlanner(policy: TuningPolicy, seed = 20261112): Planner {
  switch (policy) {
    case "baseline": return new BaselinePlanner();
    case "noisy": return new NoisyPlanner(seed);
    case "protocol-slip": return new ProtocolSlipPlanner(seed);
    case "wall-bump": return new WallBumpPlanner();
  }
}
