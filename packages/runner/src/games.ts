import { gridRules, type GameRules } from "../../../apps/grid-game/src/game/rules.ts";
import { mazeRules } from "../../../apps/grid-game/src/game/rules-maze.ts";

/** 已注册的被测游戏（同一状态契约下的不同地图）。 */
export const games: Readonly<Record<string, GameRules>> = Object.freeze({
  [gridRules.id]: gridRules,
  [mazeRules.id]: mazeRules,
});
export const defaultGameId = gridRules.id;

export function gameRules(id: string): GameRules {
  const rules = games[id];
  if (!rules) throw new Error("UNKNOWN_GAME");
  return rules;
}
