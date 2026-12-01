import * as z from "zod";

/** 运行期协议版本（`doctor` 与 BuildInfo 使用）；落盘证据包仍为 0.1，见 ARTIFACT_PROTOCOL_VERSION。 */
export const PROTOCOL_VERSION = "0.2" as const;
/** 落盘证据包（快照 / manifest）版本，与运行期版本分开演进。 */
export const ARTIFACT_PROTOCOL_VERSION = "0.1" as const;
/** 带构建溯源的证据包版本（manifest 增 createdAt / buildInfo，多一个 build_info.json）。 */
export const ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE = "0.2" as const;

export const CommandSchema = z.enum([
  "move_north", "move_south", "move_east", "move_west", "interact", "wait",
]);
export const ActionIntentSchema = z.object({
  command: CommandSchema,
  targetId: z.string().max(80).nullable(),
  durationTicks: z.literal(1),
}).strict();
export const ActionSchema = ActionIntentSchema.extend({
  actionId: z.string().min(1).max(120),
  expectedStateId: z.string().min(1).max(120),
});
export type Command = z.infer<typeof CommandSchema>;
export type ActionIntent = z.infer<typeof ActionIntentSchema>;
export type Action = z.infer<typeof ActionSchema>;
export const PositionSchema = z.object({
  x: z.number().int().min(0).max(8), y: z.number().int().min(0).max(6),
}).strict();
export const ChestSchema = z.object({
  id: z.string().min(1).max(40), position: PositionSchema,
  opened: z.boolean(), reward: z.number().int().min(1).max(100),
}).strict();
export const GameStateSchema = z.object({
  version: z.literal("0.1"),
  episodeId: z.string().min(1).max(80),
  tick: z.number().int().min(0).max(10000),
  scenario: z.enum(["normal", "duplicate-reward", "blocked-route"]),
  player: PositionSchema,
  coins: z.number().int().min(0).max(1000000),
  chests: z.array(ChestSchema).length(2),
  hasKey: z.boolean(),
  keyPosition: PositionSchema,
  exitPosition: PositionSchema,
  walls: z.array(PositionSchema).max(63),
  terminated: z.boolean(),
}).strict();
export type Position = z.infer<typeof PositionSchema>;
export type Chest = z.infer<typeof ChestSchema>;
export type GameState = z.infer<typeof GameStateSchema>;
export interface Observation {
  episodeId: string;
  stateId: string;
  tick: number;
  player: Position;
  coins: number;
  chests: Chest[];
  hasKey: boolean;
  keyPosition: Position;
  exitPosition: Position;
  walls: Position[];
  legalActions: ActionIntent[];
  outcome: { terminated: boolean; truncated: boolean };
}
export interface GameEvent {
  type: "moved" | "blocked" | "reward" | "noop" | "key" | "exit" | "wait";
  targetId?: string;
  amount?: number;
}
export interface Transition {
  action: Action;
  accepted: boolean;
  reason: string | null;
  fromStateId: string;
  toStateId: string;
  events: GameEvent[];
}
export const TransitionSchema = z.object({
  action: ActionSchema, accepted: z.boolean(), reason: z.string().max(200).nullable(),
  fromStateId: z.string().max(120), toStateId: z.string().max(120),
  events: z.array(z.object({
    type: z.enum(["moved", "blocked", "reward", "noop", "key", "exit", "wait"]),
    targetId: z.string().max(80).optional(), amount: z.number().finite().optional(),
  }).strict()).max(10),
}).strict();
export interface AssertionResult {
  ruleId: string;
  passed: boolean;
  expected: number;
  actual: number;
  actionId: string;
  message: string;
}
export const PlanSchema = z.object({
  action: ActionIntentSchema,
  reason: z.string().min(1).max(600),
  evidenceStateId: z.string().max(120),
}).strict();
export type Plan = z.infer<typeof PlanSchema>;
export const RecoverySchema = z.object({
  level: z.enum(["L1", "L2", "L3"]),
  evidenceId: z.string().max(120),
  change: z.string().min(1).max(600),
  strategyVersion: z.number().int().min(1).max(20),
}).strict();
export type RecoveryEvent = z.infer<typeof RecoverySchema>;
export const SnapshotSchema = z.object({
  protocolVersion: z.literal(ARTIFACT_PROTOCOL_VERSION),
  rng: z.object({ kind: z.literal("not_applicable"), seed: z.null() }).strict(),
  state: GameStateSchema,
  receipts: z.array(z.object({
    actionId: z.string(), action: ActionSchema,
    transition: TransitionSchema,
  }).strict()).max(1000),
}).strict();
export type Snapshot = z.infer<typeof SnapshotSchema>;
export interface StepRecord {
  action: Action;
  before: GameState;
  after: GameState;
  transition: Transition;
  assertions: AssertionResult[];
  reason: string;
}
export const ProviderSchema = z.object({
  mode: z.enum(["baseline", "local-model", "remote-model", "manual"]),
  model: z.string().max(120),
}).strict();
export type Provider = z.infer<typeof ProviderSchema>;
export interface EpisodeResult {
  status: "DEFECT_CONFIRMED" | "GAME_TERMINATED" | "BUDGET_TRUNCATED" | "ENVIRONMENT_FAILURE";
  initial: Snapshot;
  steps: StepRecord[];
  provider: Provider;
  recoveries: RecoveryEvent[];
  modelCalls: number;
  error: string | null;
}
export interface GameAdapter {
  observe(): Observation;
  act(action: Action): Transition;
}
export const CapabilitiesSchema = z.object({
  playable: z.boolean(),
  observable: z.boolean(),
  deterministicReplay: z.boolean(),
  parameterizable: z.boolean(),
  repairable: z.enum(["none", "bounded-recipe", "source-patch"]),
  platforms: z.array(z.enum(["webgl", "windows", "weixin", "editor"])).max(4),
  notes: z.string().max(600).optional(),
}).strict();
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

export const BuildInfoSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  engine: z.string().min(1).max(80),
  engineVersion: z.string().min(1).max(80),
  gameId: z.string().min(1).max(80),
  // null = 工作树尚未提交（buildHash 仍可复现内容）；不虚构 commit。
  commit: z.string().regex(/^[a-f0-9]{7,40}$/).nullable(),
  buildHash: z.string().regex(/^[a-f0-9]{64}$/),
  platform: z.enum(["webgl", "windows", "weixin", "editor"]),
  resolution: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }).strict(),
  locale: z.string().min(2).max(20),
  input: z.enum(["keyboard-mouse", "touch", "gamepad", "scripted"]),
  createdAt: z.string().min(10).max(40),
}).strict();
export type BuildInfo = z.infer<typeof BuildInfoSchema>;

export const planJsonSchema = z.toJSONSchema(PlanSchema, { target: "draft-07" });

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key =>
      `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** WebGL 状态桥契约（注入方与消费方共用的单一事实源）。 */
export * from "./bridge.ts";
/** 纯视觉 Agent 契约；不读取结构化游戏状态或页面内部数据。 */
export * from "./visual-agent.ts";
