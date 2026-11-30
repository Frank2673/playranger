import type { GameState } from "../../../../packages/protocol/src/index.ts";
import { gridRules, type GameRules } from "./rules.ts";

/**
 * 第二个实现：同一规则集、不同地图与奖励（不是第二品类）。
 *
 * 用途是证明 runner 不再绑定单一地图：`--game grid-maze` 走同一套
 * episode / replay / oracle，只是初始状态不同。真正的第二游戏需要 C 方案。
 */
export const mazeRules: GameRules = {
  ...gridRules,
  id: "grid-maze",
  createInitialState: (scenario, episodeId = "maze-01"): GameState => {
    const base = gridRules.createInitialState(scenario, episodeId);
    return {
      ...base,
      player: { x: 2, y: 3 },
      chests: [
        { id: "chest-a", position: { x: 7, y: 3 }, opened: false, reward: 12 },
        { id: "chest-b", position: { x: 7, y: 5 }, opened: false, reward: 9 },
      ],
      hasKey: false,
      keyPosition: { x: 1, y: 1 },
      exitPosition: { x: 0, y: 0 },
      // 稀疏墙体：既不挡「东进—南下—西北折返」主干，又能触发绕行。
      walls: [
        { x: 4, y: 1 }, { x: 4, y: 5 }, { x: 3, y: 0 }, { x: 6, y: 6 }, { x: 0, y: 2 },
      ],
    };
  },
};
