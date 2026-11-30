import * as z from "zod";

const IdSchema = z.string().min(1).max(120);
const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const TimestampSchema = z.string().datetime();
const PointSchema = z.object({
  x: z.number().finite().min(0).max(16384),
  y: z.number().finite().min(0).max(16384),
}).strict();
const RectSchema = PointSchema.extend({
  width: z.number().finite().positive().max(16384),
  height: z.number().finite().positive().max(16384),
}).strict();
const boundedRecord = <Value extends z.ZodType>(value: Value, max: number) =>
  z.record(z.string(), value).refine(record => Object.keys(record).length <= max, { message: `record has more than ${max} keys` });

export const VisualFrameSchema = z.object({
  id: IdSchema,
  binding: IdSchema,
  capturedAtMs: z.number().int().nonnegative(),
  width: z.number().int().positive().max(7680),
  height: z.number().int().positive().max(4320),
  sha256: HashSchema,
  png: z.instanceof(Uint8Array),
}).strict();
export type VisualFrame = z.infer<typeof VisualFrameSchema>;

export const OcrTokenSchema = z.object({
  text: z.string().max(200),
  confidence: z.number().min(0).max(1),
  rect: RectSchema,
}).strict();
export type OcrToken = z.infer<typeof OcrTokenSchema>;

export const SceneReadingSchema = z.object({
  sceneId: IdSchema,
  binding: IdSchema,
  frameId: IdSchema,
  capturedAtMs: z.number().int().nonnegative(),
  ready: z.boolean(),
  confidence: z.number().min(0).max(1),
  player: PointSchema.nullable(),
  tick: z.number().int().nonnegative().nullable(),
  coins: z.number().int().nonnegative().nullable(),
  hasKey: z.boolean().nullable(),
  controls: boundedRecord(PointSchema, 32),
  fixture: z.enum(["normal", "duplicate-reward", "blocked-route"]).nullable(),
  anomalies: z.array(z.string().max(200)).max(32),
  round: z.number().int().min(1).max(999).nullable().optional(),
  signal: z.enum(["blue", "red"]).nullable().optional(),
  selected: z.enum(["blue", "red"]).nullable().optional(),
  resolved: z.boolean().nullable().optional(),
  landmarks: z.object({
    key: PointSchema.nullable(),
    chest: PointSchema.nullable(),
    exit: PointSchema.nullable(),
  }).strict().nullable().optional(),
  walls: z.array(PointSchema).max(63).optional(),
}).strict();
export type SceneReading = z.infer<typeof SceneReadingSchema>;

const DurationSchema = z.number().int().min(1).max(2000);
export const VisualActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("key"),
    key: z.enum([
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyA", "KeyS", "KeyD",
      "Enter", "Escape", "Space", "KeyE",
    ]),
    durationMs: DurationSchema,
  }).strict(),
  z.object({
    kind: z.literal("pointer"),
    x: z.number().finite().min(0).max(16384),
    y: z.number().finite().min(0).max(16384),
    button: z.enum(["left", "right", "middle"]),
    durationMs: DurationSchema,
  }).strict(),
  z.object({
    kind: z.literal("analog"),
    dx: z.number().finite().min(-1).max(1),
    dy: z.number().finite().min(-1).max(1),
    durationMs: DurationSchema,
  }).strict(),
  z.object({
    kind: z.literal("gamepad"),
    button: z.enum(["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Start", "Back"]).nullable(),
    x: z.number().finite().min(-1).max(1).nullable(),
    y: z.number().finite().min(-1).max(1).nullable(),
    durationMs: DurationSchema,
  }).strict(),
]);
export type VisualAction = z.infer<typeof VisualActionSchema>;

export const ExpectedVisualCueSchema = z.object({
  id: IdSchema,
  region: z.string().min(1).max(120),
  predicate: z.enum(["text_contains", "number_equals", "boolean_true", "object_at", "changed"]),
  expected: z.union([z.string().max(200), z.number().finite(), z.boolean(), PointSchema]),
  tolerance: z.number().min(0).max(1).default(0),
}).strict();
export type ExpectedVisualCue = z.infer<typeof ExpectedVisualCueSchema>;

export const SubgoalSchema = z.object({
  id: IdSchema,
  description: z.string().min(1).max(600),
  expected: z.array(ExpectedVisualCueSchema).max(16),
  status: z.enum(["pending", "active", "passed", "failed", "skipped"]),
  attempts: z.number().int().min(0).max(100),
  maxAttempts: z.number().int().min(1).max(10),
  parentId: IdSchema.nullable(),
}).strict();
export type Subgoal = z.infer<typeof SubgoalSchema>;

export const MemoryRecordSchema = z.object({
  id: IdSchema,
  kind: z.enum(["frame", "action", "result", "summary", "milestone", "failure", "risk"]),
  atMs: z.number().int().nonnegative(),
  frameId: IdSchema.nullable().default(null),
  summary: z.string().min(1).max(1000),
  data: boundedRecord(z.unknown(), 64),
}).strict();
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;

export const StateAbstractionSchema = z.object({
  fingerprint: HashSchema,
  sceneId: IdSchema,
  branchId: IdSchema,
  summary: z.string().min(1).max(600),
  facts: boundedRecord(z.unknown(), 64),
  loopRisk: z.enum(["none", "watch", "high"]),
}).strict();
export type StateAbstraction = z.infer<typeof StateAbstractionSchema>;

export const AnomalyPolicySchema = z.object({
  id: IdSchema,
  anomaly: z.enum(["NO_PROGRESS", "REPEATED_ACTION", "VISUAL_ANOMALY", "TARGET_LOST", "STALE_FRAME"]),
  action: z.enum(["retry", "skip", "terminate"]),
  maxRetries: z.number().int().min(0).max(2),
  captureFrame: z.boolean(),
}).strict();
export type AnomalyPolicy = z.infer<typeof AnomalyPolicySchema>;

export const BranchCoverageSchema = z.object({
  branches: z.array(z.object({
    id: IdSchema,
    visits: z.number().int().min(0).max(10000),
    outcome: z.enum(["unvisited", "passed", "failed", "skipped"]),
    frameIds: z.array(IdSchema).max(200),
  }).strict()).max(200),
}).strict();
export type BranchCoverage = z.infer<typeof BranchCoverageSchema>;

export const VisualModelUsageSchema = z.object({
  calls: z.number().int().nonnegative().max(10000),
  successes: z.number().int().nonnegative().max(10000),
  failures: z.number().int().nonnegative().max(10000),
  timeouts: z.number().int().nonnegative().max(10000),
  aborts: z.number().int().nonnegative().max(10000),
  promptTokens: z.number().int().nonnegative().nullable(),
  completionTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  planningLatencyP95Ms: z.number().min(0).max(60000).nullable(),
}).strict();
export type VisualModelUsage = z.infer<typeof VisualModelUsageSchema>;

export const VisualCostSchema = z.object({
  estimatedUsd: z.number().finite().nonnegative().nullable(),
  reason: z.enum(["MODEL_PRICING_NOT_CONFIGURED", "LOCAL_HARDWARE_NOT_METERED", "PRICED"]),
}).strict();
export type VisualCost = z.infer<typeof VisualCostSchema>;

export const ModelUsageSummarySchema = VisualModelUsageSchema.extend({
  estimatedUsd: VisualCostSchema.shape.estimatedUsd,
  costReason: VisualCostSchema.shape.reason,
}).strict();
export type ModelUsageSummary = z.infer<typeof ModelUsageSummarySchema>;

export const VisualCheckSchema = z.object({
  id: IdSchema,
  status: z.enum(["pass", "fail", "unknown", "not-reached"]),
  frameIds: z.array(IdSchema).max(200),
  detail: z.string().max(1000),
}).strict();
export type VisualCheck = z.infer<typeof VisualCheckSchema>;

export const VisualRunReportSchema = z.object({
  schemaVersion: z.literal("1.0"),
  taskId: IdSchema,
  target: z.string().min(1).max(120),
  startedAt: TimestampSchema,
  endedAt: TimestampSchema,
  elapsedMs: z.number().int().nonnegative().max(86_400_000),
  status: z.enum(["PASS", "FAIL", "INCONCLUSIVE", "STOPPED"]),
  reason: z.string().min(1).max(2000),
  actions: z.number().int().nonnegative().max(10000),
  attempts: z.number().int().nonnegative().max(10000).optional(),
  illegalActions: z.number().int().nonnegative().max(10000).optional(),
  modelCalls: z.number().int().nonnegative().max(10000),
  provider: z.object({
    mode: z.enum(["baseline", "local-model", "remote-model", "vla"]),
    model: z.string().min(1).max(120),
  }).strict(),
  checks: z.array(VisualCheckSchema).max(200),
  anomalies: z.array(z.object({
    id: IdSchema,
    kind: z.string().max(120),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema.nullable(),
    action: z.enum(["retry", "skip", "terminate"]),
    detail: z.string().max(1000),
  }).strict()).max(200),
  branches: BranchCoverageSchema,
  evidence: boundedRecord(HashSchema, 500),
  metrics: z.object({
    perceptionHz: z.number().min(0).max(20),
    p95ActionLatencyMs: z.number().min(0).max(60000),
    p95PlanningLatencyMs: z.number().min(0).max(60000).optional(),
    loopProbability: z.number().min(0).max(1),
    anomalyRecall: z.number().min(0).max(1).nullable(),
  }).strict(),
  limitations: z.array(z.string().max(1000)).max(50),
  gameId: z.enum(["grid-lab", "signal-sort"]).optional(),
  profileVersion: z.string().min(1).max(80).optional(),
  seed: z.number().int().min(1).max(9999).optional(),
  fixture: z.string().min(1).max(80).optional(),
  arm: z.enum(["baseline", "vlm"]).optional(),
  initialFrameSha256: HashSchema.optional(),
  layoutSha256: HashSchema.optional(),
  modelUsage: VisualModelUsageSchema.optional(),
  cost: VisualCostSchema.optional(),
}).strict();
export type VisualRunReport = z.infer<typeof VisualRunReportSchema>;

export const VisualModelCallAuditSchema = z.object({
  requestId: IdSchema,
  requestedModel: z.string().min(1).max(160),
  responseModel: z.string().min(1).max(160).nullable(),
  elapsedMs: z.number().int().nonnegative().max(600_000),
  status: z.enum(["success", "error"]),
  errorCode: z.string().max(101).nullable(),
  finishReason: z.enum(["stop", "length", "content_filter", "tool_calls"]).nullable(),
  usage: z.object({
    promptTokens: z.number().int().nonnegative().nullable(),
    completionTokens: z.number().int().nonnegative().nullable(),
  }).strict(),
}).strict();
export type VisualModelCallAudit = z.infer<typeof VisualModelCallAuditSchema>;

export const VisualEvidenceProgressSchema = z.discriminatedUnion("type", [
  z.object({
    sequence: z.number().int().min(1).max(10_000),
    type: z.literal("reading"),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema,
    reading: SceneReadingSchema,
  }).strict(),
  z.object({
    sequence: z.number().int().min(1).max(10_000),
    type: z.literal("plan"),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema,
    plan: z.object({
      subgoalId: IdSchema,
      action: VisualActionSchema.nullable(),
      reason: z.string().min(1).max(600),
      complete: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    sequence: z.number().int().min(1).max(10_000),
    type: z.literal("action"),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema,
    action: boundedRecord(z.unknown(), 64),
  }).strict(),
  z.object({
    sequence: z.number().int().min(1).max(10_000),
    type: z.literal("oracle"),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema,
    oracleChecks: z.array(VisualCheckSchema).max(200),
  }).strict(),
  z.object({
    sequence: z.number().int().min(1).max(10_000),
    type: z.literal("status"),
    atMs: z.number().int().nonnegative(),
    frameId: IdSchema.nullable(),
    status: VisualRunReportSchema.shape.status,
    reason: z.string().max(2000).optional(),
  }).strict(),
]);
export type VisualEvidenceProgress = z.infer<typeof VisualEvidenceProgressSchema>;
export type VisualEvidenceProgressInput = VisualEvidenceProgress extends infer Event
  ? Event extends { sequence: number } ? Omit<Event, "sequence"> : never
  : never;

export const VisualEvidenceProfileSchema = z.object({
  schemaVersion: z.literal("1.0"),
  id: z.enum(["grid-lab", "signal-sort"]),
  version: z.string().min(1).max(80),
  task: z.string().min(1).max(600),
  viewport: z.object({
    width: z.number().int().positive().max(7680),
    height: z.number().int().positive().max(4320),
  }).strict(),
  limitations: z.array(z.string().max(1000)).max(50),
}).strict();
export type VisualEvidenceProfile = z.infer<typeof VisualEvidenceProfileSchema>;

export const VisualEvidenceSeedSchema = z.object({
  schemaVersion: z.literal("1.0"),
  gameId: z.enum(["grid-lab", "signal-sort"]),
  profileVersion: z.string().min(1).max(80),
  seed: z.number().int().min(1).max(9999),
  fixture: z.string().min(1).max(80),
  layoutSha256: HashSchema,
  layout: z.unknown(),
}).strict();
export type VisualEvidenceSeed = z.infer<typeof VisualEvidenceSeedSchema>;

export const VisualEvidenceManifestSchema = z.object({
  schemaVersion: z.literal("1.0"),
  files: z.array(z.object({
    path: z.string().min(1).max(512),
    bytes: z.number().int().nonnegative(),
    sha256: HashSchema,
  }).strict()).max(500),
  frames: z.array(z.object({
    binding: IdSchema,
    capturedAtMs: z.number().int().nonnegative(),
    frameId: IdSchema,
    height: z.number().int().positive().max(4320),
    path: z.string().min(1).max(512),
    sha256: HashSchema,
    width: z.number().int().positive().max(7680),
  }).strict()).max(200),
  actionCount: z.number().int().nonnegative().max(10_000),
  frameCount: z.number().int().nonnegative().max(200),
  framesTruncated: z.boolean(),
  droppedFrameCount: z.number().int().nonnegative().max(10_000),
  droppedFrames: z.array(IdSchema).max(200),
}).strict();
export type VisualEvidenceManifest = z.infer<typeof VisualEvidenceManifestSchema>;

export interface FrameSource {
  binding(): string;
  capture(timeoutMs: number): Promise<VisualFrame>;
  close(): Promise<void>;
}

export interface EvidenceSink {
  frame(frame: VisualFrame): Promise<void>;
  action(event: Record<string, unknown>): Promise<void>;
}

export interface IsolationProvider {
  id: string;
  kind: "local-process" | "vm";
  available(): Promise<boolean>;
  create(options: { runRoot: string; timeoutMs: number }): Promise<{ id: string; close(): Promise<void> }>;
}

export interface AgentScheduler {
  run<T>(job: { id: string; input: unknown; execute: (context: { signal: AbortSignal; runRoot: string }) => Promise<T> }): Promise<T>;
  close(): Promise<void>;
}
