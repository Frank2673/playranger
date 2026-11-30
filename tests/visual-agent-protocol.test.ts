import { describe, expect, test } from "vitest";
import {
  AnomalyPolicySchema, BranchCoverageSchema, ExpectedVisualCueSchema, MemoryRecordSchema,
  SceneReadingSchema, StateAbstractionSchema, SubgoalSchema, VisualActionSchema,
  VisualFrameSchema, VisualRunReportSchema,
} from "../packages/protocol/src/index.ts";

const frame = {
  id: "frame-1", binding: "grid-lab-browser", capturedAtMs: 1000,
  width: 1440, height: 1050, sha256: "a".repeat(64), png: new Uint8Array([1, 2, 3]),
};
const reading = {
  sceneId: "grid-lab", binding: frame.binding, frameId: frame.id, capturedAtMs: 1000,
  ready: true, confidence: .95, player: { x: 1, y: 3 }, tick: 0, coins: 0, hasKey: false,
  controls: { interact: { x: 800, y: 700 } }, fixture: "normal", anomalies: [],
};

describe("visual agent protocol", () => {
  test("accepts bounded screen-only frames and scene readings", () => {
    expect(VisualFrameSchema.parse(frame)).toEqual(frame);
    expect(SceneReadingSchema.parse(reading)).toEqual(reading);
  });

  test("rejects unknown fields and impossible frame metadata", () => {
    expect(() => VisualFrameSchema.parse({ ...frame, dom: {} })).toThrow();
    expect(() => VisualFrameSchema.parse({ ...frame, width: 0 })).toThrow();
    expect(() => VisualFrameSchema.parse({ ...frame, capturedAtMs: -1 })).toThrow();
    expect(() => SceneReadingSchema.parse({ ...reading, player: { x: -1, y: 3 } })).toThrow();
  });

  test("validates discrete, continuous, and gamepad actions", () => {
    expect(VisualActionSchema.parse({ kind: "key", key: "ArrowRight", durationMs: 80 })).toEqual({ kind: "key", key: "ArrowRight", durationMs: 80 });
    expect(VisualActionSchema.parse({ kind: "pointer", x: 10.5, y: 20, button: "left", durationMs: 40 })).toBeTruthy();
    expect(VisualActionSchema.parse({ kind: "analog", dx: -1, dy: .4, durationMs: 250 })).toBeTruthy();
    expect(VisualActionSchema.parse({ kind: "gamepad", button: "A", x: 0, y: 0, durationMs: 100 })).toBeTruthy();
    expect(() => VisualActionSchema.parse({ kind: "key", key: "F12", durationMs: 80 })).toThrow();
    expect(() => VisualActionSchema.parse({ kind: "analog", dx: 4, dy: 0, durationMs: 250 })).toThrow();
    expect(() => VisualActionSchema.parse({ kind: "pointer", x: -1, y: 20, button: "left", durationMs: 40 })).toThrow();
  });

  test("defines expected visual cues and bounded hierarchical subgoals", () => {
    const cue = ExpectedVisualCueSchema.parse({
      id: "coins-15", region: "hud.coins", predicate: "number_equals", expected: 15,
    });
    const goal = SubgoalSchema.parse({
      id: "reward", description: "宝箱只发一次奖励", expected: [cue],
      status: "pending", attempts: 0, maxAttempts: 3, parentId: "root",
    });
    expect(goal.expected).toEqual([cue]);
    expect(() => SubgoalSchema.parse({ ...goal, maxAttempts: 0 })).toThrow();
    expect(() => SubgoalSchema.parse({ ...goal, extra: true })).toThrow();
  });

  test("bounds memory and supports risk, milestone, failure, and summary records", () => {
    for (const kind of ["frame", "action", "result", "summary", "milestone", "failure", "risk"] as const) {
      expect(MemoryRecordSchema.parse({
        id: `${kind}-1`, kind, atMs: 10, summary: `${kind} summary`, data: {},
      })).toBeTruthy();
    }
    expect(() => MemoryRecordSchema.parse({ id: "x", kind: "secret", atMs: 10, summary: "x", data: {} })).toThrow();
  });

  test("defines stable state abstractions, anomaly policies, and branch coverage", () => {
    expect(StateAbstractionSchema.parse({
      fingerprint: "f".repeat(64), sceneId: "grid-lab", branchId: "route-a",
      summary: "near chest", facts: { coins: 15 }, loopRisk: "none",
    })).toBeTruthy();
    expect(AnomalyPolicySchema.parse({
      id: "stuck", anomaly: "NO_PROGRESS", action: "retry", maxRetries: 2, captureFrame: true,
    })).toBeTruthy();
    expect(() => AnomalyPolicySchema.parse({
      id: "stuck", anomaly: "NO_PROGRESS", action: "retry", maxRetries: 3, captureFrame: true,
    })).toThrow();
    expect(BranchCoverageSchema.parse({
      branches: [{ id: "route-a", visits: 2, outcome: "passed", frameIds: ["frame-1"] }],
    })).toBeTruthy();
  });

  test("reports honest visual verdicts, latency, evidence, and limitations", () => {
    const report = VisualRunReportSchema.parse({
      schemaVersion: "1.0", taskId: "grid-lab.reward-once.v1", target: "browser",
      startedAt: "2026-11-30T00:00:00.000Z", endedAt: "2026-11-30T00:00:01.000Z",
      elapsedMs: 1000, status: "PASS", reason: "visual cues matched", actions: 9,
      modelCalls: 0, provider: { mode: "baseline", model: "rules" },
      checks: [{ id: "reward", status: "pass", frameIds: ["frame-1"], detail: "0 -> 15 -> 15" }],
      anomalies: [], branches: { branches: [] }, evidence: { "report.json": "a".repeat(64) },
      metrics: { perceptionHz: 4, p95ActionLatencyMs: 90, loopProbability: 0, anomalyRecall: null },
      limitations: ["Windows native adapter not exercised"],
    });
    expect(report.status).toBe("PASS");
    expect(report.metrics.anomalyRecall).toBeNull();
    expect(() => VisualRunReportSchema.parse({ ...report, status: "SUCCESS" })).toThrow();
    expect(() => VisualRunReportSchema.parse({ ...report, metrics: { ...report.metrics, perceptionHz: 100 } })).toThrow();
  });
});
