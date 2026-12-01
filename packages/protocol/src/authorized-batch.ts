import * as z from "zod";
import { createHash } from "node:crypto";
import { canonical } from "./index.ts";

const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const Digest = z.string().regex(/^[a-f0-9]{64}$/);
// Exact static URLs only. No credentials, query data, encoded paths or wildcard scope.
export function publicTestUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("BATCH_URL_REJECTED"); }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash
    || !/^[a-z0-9.-]+$/.test(url.hostname) || !url.hostname.includes(".")
    || !/^[A-Za-z0-9/_.-]*$/.test(url.pathname)
    || /(?:^|\/)(?:api|auth|admin|account|login|logout|user|users|profile|payment|checkout|graphql|database|export)(?:\/|$)/i.test(url.pathname)
    || /\.(?:env|sql|sqlite|db|bak|log|map)$/i.test(url.pathname)
    || /(?:^|\/)(?:\.[^/]|[^/]*secret[^/]*|[^/]*credential[^/]*)/i.test(url.pathname)
    || url.href !== raw) throw new Error("BATCH_URL_REJECTED");
  return url;
}
const Url = z.string().max(500).refine(raw => { try { publicTestUrl(raw); return true; } catch { return false; } });
const staticMime: Record<string, RegExp> = {
  script: /^(?:text|application)\/(?:javascript|ecmascript)$/,
  stylesheet: /^text\/css$/, image: /^image\/[a-z0-9.+-]+$/,
  font: /^(?:font\/[a-z0-9.+-]+|application\/(?:font-woff|vnd.ms-fontobject))$/,
  media: /^(?:audio|video)\/[a-z0-9.+-]+$/,
};
export const AuthorizedTargetSchema = z.object({
  id: Id, buildId: Id, url: Url,
  resources: z.array(z.object({
    url: Url, kind: z.enum(["script", "stylesheet", "image", "font", "media"]),
    mime: z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/),
  }).strict().refine(resource => staticMime[resource.kind]!.test(resource.mime))).max(100),
  requireCanvas: z.boolean(),
}).strict().refine(target => new Set([target.url, ...target.resources.map(item => item.url)]).size === target.resources.length + 1);
export type AuthorizedTarget = z.infer<typeof AuthorizedTargetSchema>;
export const BatchPlanSchema = z.object({
  version: z.literal("authorized-batch-0.1"), batchId: Id,
  budgetPerTarget: z.object({
    maxMs: z.number().int().min(1000).max(60000),
    maxRequests: z.number().int().min(1).max(200),
    maxBytes: z.number().int().min(1024).max(32 * 1024 * 1024),
  }).strict(),
  targets: z.array(AuthorizedTargetSchema).min(1).max(20),
}).strict().refine(plan => new Set(plan.targets.map(target => target.id)).size === plan.targets.length
  && new Set(plan.targets.map(target => target.url)).size === plan.targets.length);
export type BatchPlan = z.infer<typeof BatchPlanSchema>;
export const BatchAuthorizationSchema = z.object({
  version: z.literal("authorized-batch-0.1"), batchId: Id, planSha256: Digest,
  grants: z.array(z.object({
    targetId: Id, targetSha256: Digest, status: z.enum(["pending", "granted", "revoked"]),
    authorityId: Id, reference: Id,
    approvedAt: z.string().datetime({ offset: true }).nullable(),
    expiresAt: z.string().datetime({ offset: true }).nullable(),
    rightsConfirmed: z.boolean(), testEnvironment: z.boolean(), syntheticDataOnly: z.boolean(),
    safeGetOnly: z.boolean(), browserExecution: z.boolean(), metricsStorage: z.boolean(),
  }).strict()).max(20),
}).strict().refine(auth => new Set(auth.grants.map(grant => grant.targetId)).size === auth.grants.length);
export type BatchAuthorization = z.infer<typeof BatchAuthorizationSchema>;
export const batchDigest = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

export function checkBatchAuthorization(plan: BatchPlan, auth: BatchAuthorization, now = Date.now()) {
  const globalMatch = auth.batchId === plan.batchId && auth.planSha256 === batchDigest(plan)
    && auth.grants.every(grant => plan.targets.some(target => target.id === grant.targetId));
  const targets = plan.targets.map(target => {
    const grant = auth.grants.find(item => item.targetId === target.id);
    const allowed = globalMatch && Boolean(grant && grant.targetSha256 === batchDigest(target)
      && grant.status === "granted" && grant.approvedAt && grant.expiresAt
      && Date.parse(grant.approvedAt) <= now && Date.parse(grant.expiresAt) > now
      && grant.rightsConfirmed && grant.testEnvironment && grant.syntheticDataOnly
      && grant.safeGetOnly && grant.browserExecution && grant.metricsStorage);
    return { targetId: target.id, allowed, code: allowed ? null : "BATCH_AUTHORIZATION_REQUIRED" };
  });
  return { allowed: targets.every(target => target.allowed), targets };
}

export function importBatchLinks(raw: string): BatchPlan {
  if (Buffer.byteLength(raw, "utf8") > 16000) throw new Error("BATCH_IMPORT_TOO_LARGE");
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 20) throw new Error("BATCH_IMPORT_COUNT");
  return BatchPlanSchema.parse({ version: "authorized-batch-0.1", batchId: "imported-batch",
    budgetPerTarget: { maxMs: 15000, maxRequests: 30, maxBytes: 8388608 },
    targets: lines.map((url, index) => ({ id: `game-${index + 1}`, buildId: "unverified-build", url,
      resources: [], requireCanvas: true })),
  });
}
