import type {
  Action, ActionIntent, Chest, GameState, Observation, Transition,
} from "../../../../packages/protocol/src/index.ts";
import {
  applyCommand, createInitialState, legalActions, observe, stateId,
} from "./model.ts";

/**
 * 一个「游戏」对 runner 暴露的最小规则面（2026-11-11 审计后的 B 方案）。
 *
 * 目的：runner 不再直接 import 某一个地图的 `createInitialState`。
 * 注意：状态结构仍是同一份 `GameState`（宝箱/钥匙/出口），所以这只能证明
 * 「同规则集、不同地图」可插拔；真正的第二品类需要 C 方案（world 判别联合）。
 */
export interface GameRules {
  readonly id: string;
  readonly ruleVersion: string;
  createInitialState(scenario: GameState["scenario"], episodeId?: string): GameState;
  stateId(state: GameState): string;
  legalActions(state: GameState): ActionIntent[];
  observe(state: GameState): Observation;
  applyCommand(
    state: GameState, action: Action, rewardOverride?: (chest: Chest) => number,
  ): { state: GameState; transition: Transition };
}

export const gridRules: GameRules = {
  id: "grid-fixture",
  ruleVersion: "chest-v1",
  createInitialState,
  stateId,
  legalActions,
  observe,
  applyCommand,
};
