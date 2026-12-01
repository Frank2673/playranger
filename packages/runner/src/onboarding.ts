import * as z from "zod";
import { canonical } from "../../protocol/src/index.ts";
import { PilotCheckSchema } from "../../protocol/src/pilot.ts";
import { sha256 } from "./artifact.ts";

const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/);
export const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Build = z.object({ id: Id, sha256: Hash }).strict();
const Path = z.object({
  id: Id,
  actions: z.array(Id).min(1).max(20),
  checks: z.array(PilotCheckSchema).min(1).max(12),
  expectedBadFailures: z.array(Id).max(12),
}).strict().refine(path => new Set(path.checks.map(check => check.id)).size === path.checks.length
  && new Set(path.expectedBadFailures).size === path.expectedBadFailures.length
  && path.expectedBadFailures.every(id => path.checks.some(check => check.id === id)));

const Plan = z.object({
  version: z.literal("web-onboarding-0.1"),
  kind: z.enum(["sample", "authorized-game"]),
  projectId: Id,
  builds: z.object({ bad: Build, good: Build }).strict(),
  paths: z.array(Path).length(3),
}).strict().refine(plan => new Set(plan.paths.map(path => path.id)).size === 3
  && plan.paths.some(path => path.expectedBadFailures.length > 0)
  && plan.builds.bad.id !== plan.builds.good.id && plan.builds.bad.sha256 !== plan.builds.good.sha256);

const Grant = z.object({
  status: z.literal("granted"),
  reference: Id,
  scopeSha256: Hash,
  approvedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  rightsConfirmed: z.literal(true),
  testBuildOnly: z.literal(true),
  syntheticDataOnly: z.literal(true),
}).strict();

export const onboardingDigest = (value: unknown) => sha256(canonical(value));
export type OnboardingPlan = z.infer<typeof Plan>;
export type OnboardingPath = z.infer<typeof Path>;
export const attemptsPerBuild = 3;
export const parsePlan = (value: unknown) => Plan.parse(value);

export function reviewScope(plan: OnboardingPlan, approval: unknown, now = new Date()) {
  const scopeSha256 = onboardingDigest(plan);
  const result = Grant.safeParse(approval);
  const grant = result.success ? result.data : undefined;
  const allowed = plan.kind === "sample" || (!!grant && grant.scopeSha256 === scopeSha256
    && Date.parse(grant.approvedAt) <= now.getTime() && now.getTime() < Date.parse(grant.expiresAt));
  return { status: allowed ? "allowed" as const : "blocked" as const, scopeSha256 };
}

const Result = z.object({
  id: Id,
  verdict: z.enum(["pass", "fail", "unverified"]),
  actual: z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]),
}).strict();
const Trace = z.object({
  initial: Hash,
  digest: Hash,
  states: z.array(Hash).min(2).max(21),
  results: z.array(Result).min(1).max(12),
  failures: z.array(Id).max(12),
  unverified: z.array(Id).max(12),
}).strict();
const PathRows = z.object({
  id: Id,
  bad: z.array(Trace).length(attemptsPerBuild),
  good: z.array(Trace).length(attemptsPerBuild),
}).strict();
export type Trace = z.infer<typeof Trace>;
export type PathRows = z.infer<typeof PathRows>;

export function summarizePaths(plan: OnboardingPlan, rows: Array<{
  id: string;
  bad: Array<Pick<Trace, "initial" | "digest" | "failures" | "unverified">>;
  good: Array<Pick<Trace, "initial" | "digest" | "failures" | "unverified">>;
}>): "verified" | "unverified" {
  if (rows.length !== 3) return "unverified";
  const exactFailures = (actual: string[], expected: string[]) =>
    canonical([...actual].sort()) === canonical([...expected].sort());
  const verified = plan.paths.every((path, index) => {
    const row = rows[index];
    const initial = row?.bad[0]?.initial;
    return row?.id === path.id && initial !== undefined && (["bad", "good"] as const).every(build => {
      const tries = row[build];
      return tries.length === attemptsPerBuild && tries.every(attempt => attempt.initial === initial
        && attempt.digest === tries[0]?.digest && !attempt.unverified.length
        && exactFailures(attempt.failures, build === "bad" ? path.expectedBadFailures : []));
    });
  });
  return verified ? "verified" : "unverified";
}

export const Evidence = z.object({
  version: z.literal("web-onboarding-evidence-0.1"),
  plan: Plan,
  browserVersion: z.string().max(100),
  paths: z.array(PathRows).length(3),
}).strict();
export type Evidence = z.infer<typeof Evidence>;

const Envelope = z.object({ sha256: Hash, evidence: Evidence }).strict();
export function readEvidence(value: unknown): Evidence {
  const parsed = Envelope.safeParse(value);
  if (!parsed.success || onboardingDigest(parsed.data.evidence) !== parsed.data.sha256) {
    throw new Error("ONBOARDING_EVIDENCE_INVALID");
  }
  return parsed.data.evidence;
}
