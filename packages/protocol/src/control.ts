import * as z from "zod";

export const StartSessionSchema = z.object({
  gameId: z.enum(["grid-fixture", "grid-maze"]),
  targetKind: z.literal("test-fixture"),
  provider: z.enum(["baseline", "model"]),
  scenario: z.enum(["normal", "duplicate-reward", "blocked-route"]),
  maxActions: z.number().int().min(1).max(100),
  maxModelCalls: z.number().int().min(1).max(100),
  maxMs: z.number().int().min(1000).max(120000),
  strategyRecovery: z.boolean().default(true),
}).strict();
export type StartSession = z.infer<typeof StartSessionSchema>;
export const SessionIdSchema = z.string().regex(/^session-[a-f0-9-]{36}$/);
export interface SessionEvent {
  sequence: number;
  type: "started" | "resume" | "round" | "recovery" | "submitted" | "step" | "model-call" | "finished" | "error";
  at: string;
  detail: string;
}
export interface SessionView {
  id: string;
  gameId: StartSession["gameId"];
  targetKind: "test-fixture";
  requestedProvider: StartSession["provider"];
  state: "running" | "completed" | "cancelled" | "failed";
  outcome: string | null;
  actions: number;
  violations: number;
  modelCalls: number;
  caseId: string | null;
  caseIds: string[];
  rounds: number;
  recoveries: number;
  errorCode: string | null;
  events: SessionEvent[];
  /** 恢复语义：同一 sessionId 的新 attempt 数，首次为 1。 */
  attempts: number;
  startedAt: string | null;
  lastResumedAt: string | null;
  /** session.json 是否已落盘；false 的旧数据只能只读展示。 */
  durable: boolean;
}

/** 历史查询摘要：可能来自磁盘推导，绝不伪造成 SessionView。 */
export interface SessionSummary {
  id: string;
  gameId: string | null;
  requestedProvider: string | null;
  state: string;
  outcome: string | null;
  errorCode: string | null;
  actions: number | null;
  violations: number | null;
  modelCalls: number | null;
  rounds: number | null;
  attempts: number | null;
  durable: boolean;
  interrupted: boolean;
  sourcePath: string | null;
  sha256: string | null;
  fields: { stored: string[]; derived: string[] };
}
export const VisualJobSchema = z.object({
  caseId: z.string().regex(/^visual-[a-zA-Z0-9-]{1,80}$/),
  contractFile: z.string().regex(/^examples\/[a-zA-Z0-9_-]+\.json$/),
}).strict();

export const VisualRunRequestSchema = z.object({
  gameId: z.enum(["grid-lab", "signal-sort"]),
  fixture: z.string().min(1).max(80),
  seed: z.number().int().min(1).max(9999),
  arm: z.enum(["baseline", "vlm"]),
  maxActions: z.number().int().min(1).max(24).default(24),
  maxFrames: z.number().int().min(1).max(200).default(200),
  timeoutMs: z.number().int().min(1000).max(600000).default(300000),
}).strict().superRefine((request, context) => {
  const fixtures = request.gameId === "grid-lab"
    ? ["normal", "duplicate-reward", "blocked-route"]
    : ["normal", "duplicate-submit"];
  if (!fixtures.includes(request.fixture)) {
    context.addIssue({ code: "custom", path: ["fixture"], message: "INVALID_PROFILE_FIXTURE" });
  }
});
export type VisualRunRequest = z.infer<typeof VisualRunRequestSchema>;
