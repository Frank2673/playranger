import type { ActionIntent, Observation, Plan, RecoveryEvent, Transition } from "../../protocol/src/index.ts";

export interface Planner {
  provider: { mode: "baseline" | "local-model" | "remote-model"; model: string };
  plan(observation: Observation, history: Plan[], signal?: AbortSignal): Promise<Plan>;
  feedback?(event: RecoveryEvent): void;
  observeTransition?(before: Observation, transition: Transition, after: Observation): void;
}
export class BaselinePlanner implements Planner {
  readonly provider = { mode: "baseline" as const, model: "rule-explorer-v1 (not AI)" };
  private visits = new Map<string, number>();
  private interactions = new Map<string, number>();
  async plan(observation: Observation): Promise<Plan> {
    const nearby = observation.legalActions.find(action =>
      action.command === "interact" && (this.interactions.get(action.targetId!) ?? 0) < 2);
    if (nearby) {
      this.interactions.set(nearby.targetId!, (this.interactions.get(nearby.targetId!) ?? 0) + 1);
      return { action: nearby, reason: "规则基线：验证合法交互及重复交互的奖励约束。", evidenceStateId: observation.stateId };
    }
    const remaining = observation.chests.find(chest => (this.interactions.get(chest.id) ?? 0) < 2);
    const target = remaining?.position ?? (observation.hasKey ? observation.exitPosition : observation.keyPosition);
    const offsets = [
      ["move_east", 1, 0], ["move_north", 0, -1], ["move_south", 0, 1], ["move_west", -1, 0],
    ] as const;
    const candidates = offsets.map(([command, dx, dy]) => {
      const position = { x: observation.player.x + dx, y: observation.player.y + dy };
      const key = `${position.x},${position.y}`;
      return { command, position, key, score:
        Math.abs(position.x - target.x) + Math.abs(position.y - target.y)
        + (this.visits.get(key) ?? 0) * 3 };
    }).filter(({ position }) => position.x >= 0 && position.x <= 8 && position.y >= 0 && position.y <= 6
      && !observation.walls.some(wall => wall.x === position.x && wall.y === position.y))
      .sort((a, b) => a.score - b.score);
    const best = candidates[0];
    if (best) this.visits.set(best.key, (this.visits.get(best.key) ?? 0) + 1);
    const action: ActionIntent = { command: best?.command ?? "wait", targetId: null, durationTicks: 1 };
    return { action, reason: "规则基线：选择可见、可通行且较少访问的相邻格。", evidenceStateId: observation.stateId };
  }
}
