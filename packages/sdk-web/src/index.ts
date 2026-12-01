import {
  ActionSchema, GameStateSchema, SnapshotSchema, canonical,
  type Action, type GameAdapter, type GameState, type Snapshot, type Transition, type Chest,
} from "../../protocol/src/index.ts";
import { gridRules, type GameRules } from "../../../apps/grid-game/src/game/rules.ts";

export class GameSession implements GameAdapter {
  /** 该会话使用的规则集（runner/replay 通过它取 stateId，不再直接依赖某个地图）。 */
  readonly rules: GameRules;
  private state: GameState;
  private rewardOverride?: (chest: Chest) => number;
  private receipts = new Map<string, { action: Action; transition: Transition }>();
  constructor(initial: GameState, rewardOverride?: (chest: Chest) => number, rules: GameRules = gridRules) {
    this.rules = rules;
    this.state = GameStateSchema.parse(structuredClone(initial));
    this.rewardOverride = rewardOverride;
  }
  observe() { return this.rules.observe(this.state); }
  inspect(): GameState { return structuredClone(this.state); }
  act(raw: Action): Transition {
    const action = ActionSchema.parse(raw);
    const previous = this.receipts.get(action.actionId);
    if (previous) {
      if (canonical(previous.action) !== canonical(action)) throw new Error("ACTION_ID_CONFLICT");
      return structuredClone(previous.transition);
    }
    if (this.receipts.size >= 1000) throw new Error("RECEIPT_LIMIT");
    const result = this.rules.applyCommand(this.state, action, this.rewardOverride);
    this.state = result.state;
    this.receipts.set(action.actionId, { action: structuredClone(action), transition: result.transition });
    return structuredClone(result.transition);
  }
  checkpoint(): Snapshot {
    return {
      protocolVersion: "0.1", rng: { kind: "not_applicable", seed: null },
      state: this.inspect(),
      receipts: [...this.receipts].map(([actionId, value]) => ({
        actionId, action: structuredClone(value.action), transition: structuredClone(value.transition),
      })),
    };
  }
  restore(raw: unknown): void {
    const snapshot = SnapshotSchema.parse(raw);
    const ids = new Set<string>();
    for (const receipt of snapshot.receipts) {
      if (ids.has(receipt.actionId) || receipt.actionId !== receipt.action.actionId
        || canonical(receipt.transition.action) !== canonical(receipt.action)) throw new Error("INVALID_RECEIPT");
      ids.add(receipt.actionId);
    }
    this.state = structuredClone(snapshot.state);
    this.receipts = new Map(snapshot.receipts.map(receipt =>
      [receipt.actionId, { action: receipt.action, transition: receipt.transition }]));
  }
}
