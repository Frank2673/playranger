import {
  SubgoalSchema,
  type MemoryRecord,
  type SceneReading,
  type Subgoal,
  type VisualAction,
  type VisualFrame,
} from "../../../protocol/src/index.ts";

export type VisualPlan = {
  subgoalId: string;
  action: VisualAction | null;
  reason: string;
  complete: boolean;
};

export interface VisualPlanner {
  plan(reading: SceneReading, memory: VisualMemoryLike, signal?: AbortSignal, frame?: VisualFrame): Promise<VisualPlan>;
  replan?(goal: Subgoal, reading: SceneReading, reason: string): Subgoal[];
}

export type VisualMemoryLike = {
  recent(kind?: MemoryRecord["kind"], limit?: number): MemoryRecord[];
};

const APPROVED_TASK = "拿到钥匙并验证宝箱只发一次奖励";
const KEY_POSITION = { x: 6, y: 2 } as const;
const CHEST_POSITION = { x: 6, y: 3 } as const;
const LEGACY_CHEST = { x: 6, y: 4 } as const;

function subgoal(
  id: string,
  description: string,
  parentId: string | null,
  expected: Subgoal["expected"] = [],
): Subgoal {
  return SubgoalSchema.parse({
    id, description, expected, status: "pending", attempts: 0, maxAttempts: 3, parentId,
  });
}

export function decomposeTask(text: string): Subgoal[] {
  if (text.normalize("NFKC").trim() !== APPROVED_TASK) throw new Error("UNKNOWN_TASK");
  return [
    subgoal("root", "拿到钥匙并验证宝箱只发一次奖励", null),
    subgoal("acquire-key", "移动到标定的钥匙位置并确认钥匙可见", "root", [
      { id: "key-visible", region: "hud.key", predicate: "boolean_true", expected: true, tolerance: 0 },
      { id: "key-location", region: "board.player", predicate: "object_at", expected: KEY_POSITION, tolerance: 0 },
    ]),
    subgoal("reach-chest", "移动到标定的右侧宝箱邻格", "root", [
      { id: "chest-location", region: "board.player", predicate: "object_at", expected: CHEST_POSITION, tolerance: 0 },
    ]),
    subgoal("interact-once", "点击一次交互并观察首次奖励", "root", [
      { id: "interaction-processed", region: "hud.tick", predicate: "changed", expected: true, tolerance: 0 },
      { id: "first-reward-observed", region: "hud.coins", predicate: "changed", expected: true, tolerance: 0 },
    ]),
    subgoal("verify-no-repeat", "第二次交互后确认金币不再增加", "root", [
      { id: "second-reward-unchanged", region: "hud.coins", predicate: "changed", expected: false, tolerance: 0 },
    ]),
  ];
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
}

function stop(plan: VisualPlan, signal?: AbortSignal): never {
  throw abortReason(signal);
}

type GridPoint = { x: number; y: number };

function routeStep(player: GridPoint, target: GridPoint, reading: SceneReading): VisualAction | null {
  const blocked = new Set((reading.walls ?? []).map(point => `${point.x},${point.y}`));
  const queue: Array<{ point: GridPoint; first: GridPoint | null }> = [{ point: player, first: null }];
  const visited = new Set([`${player.x},${player.y}`]);
  const directions = [
    { x: 1, y: 0, key: "ArrowRight" },
    { x: -1, y: 0, key: "ArrowLeft" },
    { x: 0, y: 1, key: "ArrowDown" },
    { x: 0, y: -1, key: "ArrowUp" },
  ] as const;
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    for (const direction of directions) {
      const next = { x: current.point.x + direction.x, y: current.point.y + direction.y };
      const id = `${next.x},${next.y}`;
      if (next.x < 0 || next.x > 8 || next.y < 0 || next.y > 6 || blocked.has(id) || visited.has(id)) continue;
      if (reading.landmarks?.chest?.x === next.x && reading.landmarks.chest.y === next.y) continue;
      const first = current.first ?? next;
      if (next.x === target.x && next.y === target.y) {
        return { kind: "key", key: first.x > player.x ? "ArrowRight" : first.x < player.x ? "ArrowLeft" : first.y > player.y ? "ArrowDown" : "ArrowUp", durationMs: 120 };
      }
      visited.add(id);
      queue.push({ point: next, first });
    }
  }
  return null;
}

function approachStep(player: GridPoint, chest: GridPoint, reading: SceneReading): VisualAction | null {
  const adjacent = [
    { x: chest.x + 1, y: chest.y }, { x: chest.x - 1, y: chest.y },
    { x: chest.x, y: chest.y + 1 }, { x: chest.x, y: chest.y - 1 },
  ].filter(point => point.x >= 0 && point.x <= 8 && point.y >= 0 && point.y <= 6
    && !(reading.walls ?? []).some(wall => wall.x === point.x && wall.y === point.y));
  let best: VisualAction | null = null;
  let shortest = Infinity;
  for (const target of adjacent) {
    const action = routeStep(player, target, reading);
    if (!action) continue;
    let point = player;
    let length = 0;
    while ((point.x !== target.x || point.y !== target.y) && length < 64) {
      const next = routeStep(point, target, reading);
      if (!next || next.kind !== "key") break;
      point = {
        x: point.x + (next.key === "ArrowRight" ? 1 : next.key === "ArrowLeft" ? -1 : 0),
        y: point.y + (next.key === "ArrowDown" ? 1 : next.key === "ArrowUp" ? -1 : 0),
      };
      length++;
    }
    if (length < shortest) { shortest = length; best = action; }
  }
  return best;
}

function incomplete(subgoalId: string, reason: string): VisualPlan {
  return { subgoalId, action: null, reason, complete: false };
}

type GridLabSubgoalId = "acquire-key" | "reach-chest" | "interact-once" | "verify-no-repeat";

/** Screen-only, calibrated route. It consumes no game state or structured bridge. */
export class GridLabRulePlanner implements VisualPlanner {
  private chestTick: number | null = null;
  private chestCoins: number | null = null;
  private chestReward: number | null = null;
  private lastIssuedTick: number | null = null;
  private lastIssuedFrameId: string | null = null;
  private terminal: VisualPlan | null = null;
  private activeSubgoalId: GridLabSubgoalId = "acquire-key";

  async plan(reading: SceneReading, _memory: VisualMemoryLike, signal?: AbortSignal): Promise<VisualPlan> {
    if (signal?.aborted) stop(this.terminal ?? incomplete(this.activeSubgoalId, "CANCELLED"), signal);
    if (this.terminal) return this.terminal;
    if (reading.fixture === "blocked-route") {
      return incomplete("acquire-key", "BLOCKED_ROUTE: visual fixture reports an obstructed route; no input dispatched");
    }
    if (!reading.ready || reading.confidence < 0.5) {
      return incomplete(this.activeSubgoalId, "VISUAL_EVIDENCE_NOT_READY: waiting for a usable scene reading");
    }
    const player = reading.player;
    if (!player || !Number.isSafeInteger(player.x) || !Number.isSafeInteger(player.y)
      || player.x < 0 || player.x > 8 || player.y < 0 || player.y > 6) {
      return incomplete(this.activeSubgoalId, "PLAYER_POSITION_UNKNOWN: no calibrated player anchor; no input dispatched");
    }

    const dynamic = reading.fixture === null;
    if (reading.hasKey === null) {
      return incomplete("acquire-key", "VISUAL_LANDMARK_UNKNOWN: key acquisition evidence is not visible; no input dispatched");
    }
    if (reading.hasKey !== true) {
      const key = reading.landmarks?.key ?? (dynamic ? null : KEY_POSITION);
      if (!key) {
        return incomplete("acquire-key", "VISUAL_LANDMARK_UNKNOWN: visible key is missing; no input dispatched");
      }
      this.activeSubgoalId = "acquire-key";
      this.chestTick = null;
      this.chestCoins = null;
      this.chestReward = null;
      this.lastIssuedTick = null;
      this.lastIssuedFrameId = null;
      if (player.x === key.x && player.y === key.y) {
        return incomplete("acquire-key", "KEY_CUE_NOT_VISIBLE: at the visible key location but acquisition is unconfirmed");
      }
      const action = routeStep(player, key, reading);
      if (!action) return incomplete("acquire-key", "BLOCKED_ROUTE: no visible path to the key; no input dispatched");
      return {
        subgoalId: "acquire-key", action,
        reason: `Move one grid step toward the visible key at (${key.x},${key.y})`, complete: false,
      };
    }

    const chest = reading.landmarks?.chest ?? (dynamic ? null : LEGACY_CHEST);
    if (!chest) return incomplete("reach-chest", "VISUAL_LANDMARK_UNKNOWN: visible chest is missing; no input dispatched");
    const adjacent = Math.abs(player.x - chest.x) + Math.abs(player.y - chest.y) === 1;
    if (!adjacent) {
      this.activeSubgoalId = "reach-chest";
      this.chestTick = null;
      this.chestCoins = null;
      this.chestReward = null;
      this.lastIssuedTick = null;
      this.lastIssuedFrameId = null;
      const action = approachStep(player, chest, reading);
      if (!action) return incomplete("reach-chest", "BLOCKED_ROUTE: no visible path beside the chest; no input dispatched");
      return {
        subgoalId: "reach-chest", action,
        reason: `Move one grid step toward a visible cell beside the chest at (${chest.x},${chest.y})`, complete: false,
      };
    }
    if (reading.tick === null || reading.coins === null) {
      this.activeSubgoalId = "interact-once";
      return incomplete("interact-once", "INTERACTION_EVIDENCE_UNKNOWN: tick and coins must both be visible");
    }
    if (this.chestTick === null || reading.tick < this.chestTick) {
      this.activeSubgoalId = "interact-once";
      if (reading.coins !== 0) {
        return incomplete("interact-once", "INITIAL_COINS_UNKNOWN: calibrated verification requires a visible zero baseline");
      }
      this.chestTick = reading.tick;
      this.chestCoins = reading.coins;
      this.chestReward = null;
    }
    const elapsed = reading.tick - this.chestTick;
    this.activeSubgoalId = elapsed === 0 ? "interact-once" : "verify-no-repeat";
    if (reading.tick === this.lastIssuedTick && reading.frameId === this.lastIssuedFrameId) {
      return incomplete(this.activeSubgoalId, "WAITING_FOR_NEW_FRAME: repeated reading cannot authorize another interaction");
    }
    if (elapsed === 0 && reading.coins === this.chestCoins) {
      const control = reading.controls.interact;
      if (!control) return incomplete("interact-once", "INTERACT_CONTROL_UNKNOWN: calibrated interaction control is not visible");
      this.lastIssuedTick = reading.tick;
      this.lastIssuedFrameId = reading.frameId;
      return {
        subgoalId: "interact-once",
        action: { kind: "pointer", x: control.x, y: control.y, button: "left", durationMs: 80 },
        reason: "Click the visible interaction control once", complete: false,
      };
    }
    if (elapsed === 1 && this.chestCoins !== null && reading.coins > this.chestCoins) {
      this.chestReward ??= reading.coins - this.chestCoins;
      const control = reading.controls.interact;
      if (!control) return incomplete("verify-no-repeat", "INTERACT_CONTROL_UNKNOWN: calibrated interaction control is not visible");
      this.lastIssuedTick = reading.tick;
      this.lastIssuedFrameId = reading.frameId;
      return {
        subgoalId: "verify-no-repeat",
        action: { kind: "pointer", x: control.x, y: control.y, button: "left", durationMs: 80 },
        reason: `First reward of ${this.chestReward} is visible; click once more to test the no-repeat invariant`, complete: false,
      };
    }
    if (elapsed === 2 && this.chestCoins !== null && this.chestReward !== null) {
      const expectedCoins = this.chestCoins + this.chestReward;
      if (reading.coins === expectedCoins) {
        this.terminal = {
          subgoalId: "verify-no-repeat", action: null,
          reason: `VISUAL_REWARD_ONCE_VERIFIED: observed coins ${this.chestCoins} -> ${expectedCoins} -> ${reading.coins} with two processed interactions`, complete: true,
        };
        return this.terminal;
      }
      if (reading.coins === this.chestCoins + this.chestReward * 2) {
        this.terminal = {
          subgoalId: "verify-no-repeat", action: null,
          reason: `REWARD_REPEATED: observed coins ${this.chestCoins} -> ${expectedCoins} -> ${reading.coins} after the second interaction`, complete: false,
        };
        return this.terminal;
      }
    }
    return incomplete("verify-no-repeat", "INTERACTION_NOT_OBSERVED: tick/coin sequence does not prove the expected interaction");
  }
}

export interface HierarchicalPlannerOptions {
  task?: string;
  subgoals?: Subgoal[];
  maxFailures?: number;
  maxReplans?: number;
  maxPlans?: number;
}

export class HierarchicalPlanner implements VisualPlanner {
  private readonly delegate: VisualPlanner;
  private readonly goals: Map<string, Subgoal>;
  private readonly attemptCounts = new Map<string, number>();
  private readonly maxFailures: number;
  private readonly maxReplans: number;
  private readonly maxPlans: number;
  private current: Subgoal;
  private failures = 0;
  private replans = 0;
  private plans = 0;
  private terminalReason: string | null = null;
  private lastAction: string | null = null;
  private lastReading: string | null = null;

  constructor(delegate: VisualPlanner, options: HierarchicalPlannerOptions = {}) {
    if (!delegate || typeof delegate.plan !== "function") throw new Error("VISUAL_PLANNER_UNAVAILABLE");
    const goals = (options.subgoals ?? decomposeTask(options.task ?? APPROVED_TASK))
      .map(goal => SubgoalSchema.parse(goal));
    if (goals.length === 0) throw new Error("VISUAL_SUBGOALS_REQUIRED");
    const root = goals[0]!;
    this.delegate = delegate;
    this.goals = new Map(goals.map(goal => [goal.id, goal]));
    this.current = root;
    this.maxFailures = options.maxFailures ?? 3;
    this.maxReplans = options.maxReplans ?? 2;
    this.maxPlans = options.maxPlans ?? 24;
    for (const value of [this.maxFailures, this.maxReplans, this.maxPlans]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 10000) throw new Error("INVALID_PLANNER_BUDGET");
    }
  }

  get currentSubgoal(): Subgoal {
    return structuredClone(this.current);
  }

  get attempts(): number {
    return this.attemptCounts.get(this.current.id) ?? 0;
  }

  async plan(reading: SceneReading, memory: VisualMemoryLike, signal?: AbortSignal, frame?: VisualFrame): Promise<VisualPlan> {
    if (signal?.aborted) stop(incomplete(this.current.id, "CANCELLED"), signal);
    if (this.terminalReason) return incomplete(this.current.id, this.terminalReason);
    if (this.plans >= this.maxPlans) return this.escalate("ACTION_BUDGET_EXHAUSTED");
    this.plans += 1;
    const result = await this.delegate.plan(reading, memory, signal, frame);
    if (signal?.aborted) stop(incomplete(this.current.id, "CANCELLED"), signal);
    if (result.subgoalId === "root" && result.complete) {
      this.current.status = "passed";
      return result;
    }
    const next = this.goals.get(result.subgoalId);
    if (!next) return this.escalate("UNKNOWN_SUBGOAL");
    if (next.id !== this.current.id) {
      if (next.status === "passed") return this.escalate("DUPLICATE_SUBGOAL_COMPLETION");
      this.current = next;
      this.failures = 0;
      this.lastAction = null;
      this.lastReading = null;
    }
    this.current.status = "active";
    const attempts = (this.attemptCounts.get(this.current.id) ?? 0) + 1;
    this.attemptCounts.set(this.current.id, attempts);
    this.current.attempts = attempts;
    if (result.complete) {
      this.current.status = "passed";
      this.failures = 0;
      return result;
    }
    if (result.action !== null) {
      const action = JSON.stringify(result.action);
      const salient = JSON.stringify({
        ready: reading.ready, player: reading.player, tick: reading.tick,
        coins: reading.coins, hasKey: reading.hasKey, fixture: reading.fixture,
        round: reading.round, signal: reading.signal, selected: reading.selected,
        resolved: reading.resolved, anomalies: reading.anomalies,
      });
      this.failures = action === this.lastAction && salient === this.lastReading ? this.failures + 1 : 1;
      this.lastAction = action;
      this.lastReading = salient;
      if (this.failures < this.maxFailures) return result;
    } else {
      this.failures += 1;
      if (this.failures < this.maxFailures && attempts < this.current.maxAttempts) return result;
    }
    if (this.plans >= this.maxPlans) return this.escalate("ACTION_BUDGET_EXHAUSTED");
    return this.replanNow(reading, result.reason);
  }

  private replanNow(reading: SceneReading, reason: string): VisualPlan {
    if (this.replans >= this.maxReplans) return this.escalate("REPLAN_BUDGET_EXHAUSTED");
    if (!this.delegate.replan) return this.escalate("REPLAN_UNAVAILABLE");
    let replacements: Subgoal[];
    try {
      replacements = this.delegate.replan(structuredClone(this.current), reading, reason);
      if (!Array.isArray(replacements) || replacements.length === 0 || replacements.length > 16) {
        return this.escalate("INVALID_REPLAN");
      }
      replacements = replacements.map(goal => SubgoalSchema.parse(goal));
      const ids = new Set(replacements.map(goal => goal.id));
      if (ids.size !== replacements.length || ids.has(this.current.id)) return this.escalate("INVALID_REPLAN");
    } catch {
      return this.escalate("INVALID_REPLAN");
    }
    this.replans += 1;
    for (const goal of replacements) this.goals.set(goal.id, goal);
    this.current = replacements[0]!;
    this.current.status = "active";
    this.attemptCounts.set(this.current.id, 0);
    this.current.attempts = 0;
    this.failures = 0;
    this.lastAction = null;
    this.lastReading = null;
    return incomplete(this.current.id, `REPLANNED after ${reason}; awaiting fresh visual evidence`);
  }

  private escalate(reason: string): VisualPlan {
    this.terminalReason = `ESCALATION_REQUIRED: ${reason}`;
    return incomplete(this.current.id, this.terminalReason);
  }
}
