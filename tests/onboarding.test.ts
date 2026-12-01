import { expect, test } from "vitest";
import { parsePlan, reviewScope, summarizePaths } from "../packages/runner/src/onboarding.ts";

const hash = "a".repeat(64);
const check = { id: "only-once", fact: "commits", op: "eq", value: 1 };
const input = {
  version: "web-onboarding-0.1", kind: "authorized-game", projectId: "cards",
  builds: { bad: { id: "bad", sha256: hash }, good: { id: "good", sha256: "b".repeat(64) } },
  paths: [
    { id: "draw", actions: ["draw"], checks: [check], expectedBadFailures: [] },
    { id: "retry", actions: ["commit", "commit"], checks: [check], expectedBadFailures: ["only-once"] },
    { id: "resume", actions: ["resume"], checks: [check], expectedBadFailures: [] },
  ],
};

test("three distinct paths and a real expected failing rule are required", () => {
  expect(parsePlan(input).paths).toHaveLength(3);
  expect(() => parsePlan({ ...input, paths: input.paths.slice(0, 2) })).toThrow();
  expect(() => parsePlan({ ...input, paths: input.paths.map(path => ({ ...path, id: "same" })) })).toThrow();
  expect(() => parsePlan({ ...input, paths: input.paths.map(path => ({ ...path, expectedBadFailures: ["not-a-rule"] })) })).toThrow();
});

test("a grant is bound to this plan and current at time of use", () => {
  const plan = parsePlan(input);
  const now = new Date("2026-11-23T08:00:00Z");
  const before = reviewScope(plan, undefined, now);
  expect(before.status).toBe("blocked");
  const grant = { status: "granted", reference: "QA-42", scopeSha256: before.scopeSha256,
    approvedAt: "2026-11-23T00:00:00Z", expiresAt: "2026-11-24T00:00:00Z",
    rightsConfirmed: true, testBuildOnly: true, syntheticDataOnly: true };
  expect(reviewScope(plan, grant, now).status).toBe("allowed");
  expect(reviewScope(plan, { ...grant, scopeSha256: hash }, now).status).toBe("blocked");
  expect(reviewScope(plan, { ...grant, expiresAt: "2026-11-23T08:00:00Z" }, now).status).toBe("blocked");
  expect(reviewScope(plan, { ...grant, rightsConfirmed: false }, now).status).toBe("blocked");
});

test("drift and a different initial state cannot appear as verified", () => {
  const plan = parsePlan(input);
  const paths = plan.paths.map(path => {
    const row = (failures: string[]) => ({ initial: "ready", digest: "same", failures, unverified: [] as string[] });
    return { id: path.id,
      bad: Array.from({ length: 3 }, () => row(path.expectedBadFailures)),
      good: Array.from({ length: 3 }, () => row([])) };
  });
  expect(summarizePaths(plan, paths)).toBe("verified");
  paths[0]!.good[0]!.digest = "drift";
  expect(summarizePaths(plan, paths)).toBe("unverified");
  paths[0]!.good.forEach(row => { row.digest = "same"; row.initial = "different"; });
  expect(summarizePaths(plan, paths)).toBe("unverified");
  paths[0]!.good.forEach(row => { row.initial = "ready"; });
  paths[0]!.good[0]!.unverified = ["missing"];
  expect(summarizePaths(plan, paths)).toBe("unverified");
});
