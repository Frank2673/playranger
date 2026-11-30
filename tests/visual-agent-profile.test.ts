import { describe, expect, test } from "vitest";
import {
  SceneReadingSchema,
  VisualRunReportSchema,
} from "../packages/protocol/src/index.ts";
import { VisualRunRequestSchema } from "../packages/protocol/src/control.ts";
import {
  getGameProfile,
  listGameProfiles,
} from "../packages/runner/src/visual-agent/profile.ts";

const validReading = {
  sceneId: "grid-lab",
  binding: "grid-lab-browser",
  frameId: "frame-1",
  capturedAtMs: 1000,
  ready: true,
  confidence: 0.95,
  player: { x: 1, y: 3 },
  tick: 0,
  coins: 0,
  hasKey: false,
  controls: { interact: { x: 800, y: 700 } },
  fixture: null,
  anomalies: [],
};

const legacyReport = {
  schemaVersion: "1.0",
  taskId: "grid-lab.reward-once.v1",
  target: "browser",
  startedAt: "2026-11-30T00:00:00.000Z",
  endedAt: "2026-11-30T00:00:01.000Z",
  elapsedMs: 1000,
  status: "PASS",
  reason: "visual cues matched",
  actions: 9,
  modelCalls: 0,
  provider: { mode: "baseline", model: "rules" },
  checks: [{ id: "reward", status: "pass", frameIds: ["frame-1"], detail: "0 -> 15 -> 15" }],
  anomalies: [],
  branches: { branches: [] },
  evidence: { "report.json": "a".repeat(64) },
  metrics: { perceptionHz: 4, p95ActionLatencyMs: 90, loopProbability: 0, anomalyRecall: null },
  limitations: ["Windows native adapter not exercised"],
};

describe("visual profile contracts", () => {
  test("rejects unknown profiles before any game is registered", () => {
    expect(listGameProfiles()).toEqual([]);
    expect(() => getGameProfile("unknown" as never)).toThrow("UNKNOWN_GAME_PROFILE");
  });

  test("keeps seed and fixture answers out of screen readings", () => {
    for (const forbidden of [
      { seed: 1 },
      { profileVersion: "1.0.0" },
      { layoutSha256: "a".repeat(64) },
    ]) {
      const reading = { ...validReading, fixture: null, ...forbidden };
      expect(() => SceneReadingSchema.parse(reading)).toThrow();
    }
    expect(() => SceneReadingSchema.parse({ ...validReading, fixture: "duplicate-submit" })).toThrow();
  });

  test("accepts visible Signal Sort and Grid Lab landmarks without answer metadata", () => {
    expect(SceneReadingSchema.parse({
      ...validReading,
      round: 1,
      signal: "blue",
      selected: "red",
      resolved: false,
      landmarks: { key: { x: 6, y: 2 }, chest: null, exit: { x: 7, y: 3 } },
      walls: [{ x: 3, y: 1 }],
    })).toMatchObject({ round: 1, signal: "blue", selected: "red", resolved: false });
  });

  test("accepts attempted and illegal action counters for matrix rates", () => {
    const report = VisualRunReportSchema.parse({ ...legacyReport, attempts: 10, illegalActions: 1 });
    expect(report.attempts).toBe(10);
    expect(report.illegalActions).toBe(1);
  });

  test("keeps legacy visual reports parseable", () => {
    expect(VisualRunReportSchema.parse(legacyReport)).toEqual(legacyReport);
  });

  test("accepts report-only run metadata and model accounting", () => {
    const report = VisualRunReportSchema.parse({
      ...legacyReport,
      gameId: "signal-sort",
      profileVersion: "1.0.0",
      seed: 3,
      fixture: "duplicate-submit",
      arm: "vlm",
      initialFrameSha256: "b".repeat(64),
      layoutSha256: "c".repeat(64),
      modelUsage: {
        calls: 1,
        successes: 1,
        failures: 0,
        timeouts: 0,
        aborts: 0,
        promptTokens: 120,
        completionTokens: 30,
        totalTokens: 150,
        planningLatencyP95Ms: 800,
      },
      cost: { estimatedUsd: null, reason: "MODEL_PRICING_NOT_CONFIGURED" },
    });
    expect(report).toMatchObject({ gameId: "signal-sort", seed: 3, arm: "vlm" });
    expect(report.modelUsage?.totalTokens).toBe(150);
    expect(report.cost?.estimatedUsd).toBeNull();
  });
});

describe("visual run requests", () => {
  test("applies the shared visual budgets and accepts a valid Profile fixture", () => {
    expect(VisualRunRequestSchema.parse({
      gameId: "signal-sort",
      fixture: "duplicate-submit",
      seed: 3,
      arm: "vlm",
    })).toEqual({
      gameId: "signal-sort",
      fixture: "duplicate-submit",
      seed: 3,
      arm: "vlm",
      maxActions: 24,
      maxFrames: 200,
      timeoutMs: 300000,
    });
  });

  test("rejects a fixture from another game", () => {
    expect(() => VisualRunRequestSchema.parse({
      gameId: "signal-sort",
      fixture: "duplicate-reward",
      seed: 3,
      arm: "vlm",
    })).toThrow();
  });

  test("rejects seeds and budgets outside the approved bounds", () => {
    expect(() => VisualRunRequestSchema.parse({
      gameId: "grid-lab",
      fixture: "normal",
      seed: 0,
      arm: "baseline",
    })).toThrow();
    expect(() => VisualRunRequestSchema.parse({
      gameId: "grid-lab",
      fixture: "normal",
      seed: 1,
      arm: "baseline",
      maxFrames: 201,
    })).toThrow();
    expect(() => VisualRunRequestSchema.parse({
      gameId: "grid-lab",
      fixture: "normal",
      seed: 1,
      arm: "baseline",
      timeoutMs: 600001,
    })).toThrow();
  });
});
