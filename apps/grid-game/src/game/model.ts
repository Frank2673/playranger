import {
  ActionSchema, GameStateSchema, canonical,
  type Action, type ActionIntent, type GameState, type Observation,
  type Position, type Transition, type Chest,
} from "../../../../packages/protocol/src/index.ts";
import { awardChest } from "./chest.ts";
import { awardChest as defectiveAward } from "../../../../fixtures/duplicate-reward/chest.ts";
import { generateGridLabLayout } from "../../../../packages/runner/src/visual-agent/seed.ts";

export function createInitialState(scenario?: GameState["scenario"], episodeId?: string): GameState;
export function createInitialState(scenario?: GameState["scenario"], seed?: number): GameState;
export function createInitialState(
  scenario: GameState["scenario"] = "duplicate-reward", episodeIdOrSeed: string | number = "episode-01", explicitSeed?: number,
): GameState {
  const seed = typeof episodeIdOrSeed === "number" ? episodeIdOrSeed : explicitSeed;
  const episodeId = typeof episodeIdOrSeed === "string" ? episodeIdOrSeed : "episode-01";
  if (seed !== undefined) {
    const layout = generateGridLabLayout(seed, scenario);
    return {
      version: "0.1", episodeId,
      tick: 0, scenario, player: layout.player, coins: 0, chests: layout.chests,
      hasKey: false, keyPosition: layout.keyPosition, exitPosition: layout.exitPosition,
      walls: layout.walls, terminated: false,
    };
  }
  return {
    version: "0.1", episodeId, tick: 0, scenario, player: { x: 1, y: 3 }, coins: 0,
    chests: [
      { id: "chest-a", position: { x: 3, y: 2 }, opened: false, reward: 10 },
      { id: "chest-b", position: { x: 6, y: 4 }, opened: false, reward: 15 },
    ],
    hasKey: false, keyPosition: { x: 6, y: 2 }, exitPosition: { x: 7, y: 3 },
    walls: [
      { x: 4, y: 1 }, { x: 4, y: 2 }, { x: 4, y: 4 }, { x: 4, y: 5 },
      ...(scenario === "blocked-route" ? [{ x: 4, y: 3 }] : []),
    ],
    terminated: false,
  };
}
export const distance = (a: Position, b: Position): number =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
export const stateId = (state: GameState): string => `${state.episodeId}:${state.tick}`;
export const stateFingerprint = (state: GameState): string => canonical(state);
export function legalActions(state: GameState): ActionIntent[] {
  if (state.terminated) return [];
  const list: ActionIntent[] = [
    "move_north", "move_south", "move_east", "move_west", "wait",
  ].map(command => ({ command: command as ActionIntent["command"], targetId: null, durationTicks: 1 }));
  for (const chest of state.chests) {
    if (distance(chest.position, state.player) <= 1) {
      list.push({ command: "interact", targetId: chest.id, durationTicks: 1 });
    }
  }
  return list;
}
export function observe(state: GameState): Observation {
  const { episodeId, tick, player, coins, chests, hasKey, keyPosition, exitPosition, walls } = state;
  return structuredClone({
    episodeId, stateId: stateId(state), tick, player, coins, chests, hasKey,
    keyPosition, exitPosition, walls, legalActions: legalActions(state),
    outcome: { terminated: state.terminated, truncated: false },
  });
}
export function applyCommand(
  input: GameState, raw: Action, rewardOverride?: (chest: Chest) => number,
): { state: GameState; transition: Transition } {
  const state = GameStateSchema.parse(structuredClone(input));
  const action = ActionSchema.parse(raw);
  const transition: Transition = {
    action, accepted: false, reason: null,
    fromStateId: stateId(state), toStateId: stateId(state), events: [],
  };
  const reject = (reason: string) => {
    transition.reason = reason;
    return { state, transition };
  };
  if (state.terminated) return reject("GAME_TERMINATED");
  if (action.expectedStateId !== stateId(state)) return reject("STALE_STATE");
  if (state.tick >= 9999) return reject("TICK_LIMIT");
  if (!legalActions(state).some(intent => intent.command === action.command && intent.targetId === action.targetId)) {
    return reject("ACTION_NOT_AVAILABLE");
  }
  transition.accepted = true;
  const directions: Partial<Record<Action["command"], Position>> = {
    move_north: { x: 0, y: -1 }, move_south: { x: 0, y: 1 },
    move_east: { x: 1, y: 0 }, move_west: { x: -1, y: 0 },
  };
  const direction = directions[action.command];
  if (direction) {
    const next = { x: state.player.x + direction.x, y: state.player.y + direction.y };
    if (next.x < 0 || next.x > 8 || next.y < 0 || next.y > 6
      || state.walls.some(wall => wall.x === next.x && wall.y === next.y)) {
      transition.events.push({ type: "blocked" });
    } else {
      state.player = next;
      transition.events.push({ type: "moved" });
    }
  } else if (action.command === "interact") {
    // legalActions 已过滤可达目标；这里仍显式守卫，避免上游放宽规则时运行期崩在非空断言上。
    const chest = state.chests.find(item => item.id === action.targetId);
    if (!chest) return reject("ACTION_NOT_AVAILABLE");
    const handler = rewardOverride ?? (state.scenario === "duplicate-reward" ? defectiveAward : awardChest);
    const amount = handler(chest);
    state.coins += amount;
    chest.opened = true;
    transition.events.push({ type: amount ? "reward" : "noop", targetId: chest.id, amount });
  } else {
    transition.events.push({ type: "wait" });
  }
  if (!state.hasKey && distance(state.player, state.keyPosition) === 0) {
    state.hasKey = true;
    transition.events.push({ type: "key" });
  }
  if (state.hasKey && distance(state.player, state.exitPosition) === 0) {
    state.terminated = true;
    transition.events.push({ type: "exit" });
  }
  state.tick++;
  transition.toStateId = stateId(state);
  return { state: GameStateSchema.parse(state), transition };
}
