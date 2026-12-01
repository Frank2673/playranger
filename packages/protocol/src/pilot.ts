import * as z from "zod";

const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/);
const Scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);
export const PilotActionSchema = z.object({ id: Id, label: z.string().min(1).max(160) }).strict();
export const PilotSnapshotSchema = z.object({
  version: z.literal("pilot-0.1"), projectId: Id, buildId: Id,
  observationId: Id, checkpointId: Id, paused: z.literal(true),
  rng: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("not_applicable"), seed: z.null() }).strict(),
    z.object({ kind: z.literal("seeded"), seed: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/) }).strict(),
    z.object({ kind: z.literal("uncontrolled"), seed: z.null() }).strict(),
  ]),
  facts: z.record(Id, Scalar).refine(value => Object.keys(value).length <= 80),
  legalActions: z.array(PilotActionSchema).max(40), terminal: z.boolean(),
}).strict().refine(value => new Set(value.legalActions.map(action => action.id)).size === value.legalActions.length);
export type PilotSnapshot = z.infer<typeof PilotSnapshotSchema>;
export const PilotCommandSchema = z.object({ actionId: Id, expectedObservationId: Id }).strict();
export type PilotCommand = z.infer<typeof PilotCommandSchema>;
export const PilotDecisionSchema = z.object({
  actionId: Id, evidenceObservationId: Id, reason: z.string().min(1).max(500),
}).strict();
export const PilotCheckSchema = z.object({
  id: Id, fact: Id, op: z.enum(["eq", "gte", "lte"]), value: Scalar,
}).strict().refine(check => check.op === "eq" || typeof check.value === "number");
export type PilotCheck = z.infer<typeof PilotCheckSchema>;
export const PilotPathSchema = z.object({
  id: Id, objective: z.string().min(1).max(500),
  goal: z.array(PilotCheckSchema).min(1).max(12),
  invariants: z.array(PilotCheckSchema).min(1).max(20),
  baselinePriority: z.array(Id).min(1).max(40),
}).strict().refine(path => new Set([...path.goal, ...path.invariants].map(check => check.id)).size
  === path.goal.length + path.invariants.length);
export type PilotPath = z.infer<typeof PilotPathSchema>;
export const PilotPlanSchema = z.object({
  version: z.literal("pilot-0.1"),
  target: z.object({ projectId: Id, buildId: Id, kind: z.enum(["real-game", "test-fixture"]), url: z.string().url().max(240) }).strict(),
  authorization: z.object({
    status: z.enum(["pending", "granted"]), reference: z.string().min(1).max(200),
    approvedAt: z.string().datetime({ offset: true }).nullable(),
    expiresAt: z.string().datetime({ offset: true }).nullable(),
    rightsConfirmed: z.boolean(), syntheticDataOnly: z.boolean(),
    browserExecution: z.boolean(), modelDataSharing: z.boolean(),
  }).strict(),
  dataScope: z.object({ allowedFacts: z.array(Id).min(1).max(80), allowedActions: z.array(Id).min(1).max(40) }).strict(),
  budgetPerArm: z.object({
    maxActions: z.number().int().min(1).max(30), maxModelCalls: z.number().int().min(1).max(30),
    maxMs: z.number().int().min(1000).max(120000), maxTokensPerCall: z.number().int().min(100).max(2000),
  }).strict(),
  paths: z.array(PilotPathSchema).length(3),
}).strict().refine(plan => new Set(plan.paths.map(path => path.id)).size === 3);
export type PilotPlan = z.infer<typeof PilotPlanSchema>;

export function checkPilotFacts(snapshot: PilotSnapshot, checks: PilotCheck[]) {
  return checks.map(check => {
    const actual = snapshot.facts[check.fact];
    const present = Object.hasOwn(snapshot.facts, check.fact);
    const compatible = check.op === "eq" ? typeof actual === typeof check.value
      : typeof actual === "number" && typeof check.value === "number";
    const passed = present && compatible && (check.op === "eq" ? actual === check.value
      : check.op === "gte" ? (actual as number) >= (check.value as number) : (actual as number) <= (check.value as number));
    return { ...check, actual: present ? actual : null, verdict: !present || !compatible ? "unverified" as const
      : passed ? "pass" as const : "fail" as const };
  });
}
