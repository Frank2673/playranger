import { describe, expect, test } from "vitest";
import type {
  AnomalyPolicy, ExpectedVisualCue, SceneReading, Subgoal, VisualRunReport,
} from "../packages/protocol/src/visual-agent.ts";
import {
  applyAnomalyPolicy, evaluateCue, evaluateRewardOnce, evaluateSubgoal,
} from "../packages/runner/src/visual-agent/oracle.ts";
import { renderVisualReport } from "../packages/runner/src/visual-agent/report.ts";

function reading(frameId: string, overrides: Partial<SceneReading> = {}): SceneReading {
  return {
    sceneId: "grid-lab", binding: "grid-lab-browser", frameId, capturedAtMs: 1000,
    ready: true, confidence: 0.95, player: { x: 1, y: 3 }, tick: 0, coins: 0, hasKey: false,
    controls: { interact: { x: 800, y: 700 } }, fixture: "normal", anomalies: [],
    ...overrides,
  };
}

function cue(overrides: Partial<ExpectedVisualCue>): ExpectedVisualCue {
  return { id: "cue", region: "hud.coins", predicate: "number_equals", expected: 15, tolerance: 0, ...overrides };
}

function goal(expected: ExpectedVisualCue[]): Subgoal {
  return {
    id: "reward", description: "Verify visible reward", expected, status: "active",
    attempts: 0, maxAttempts: 3, parentId: "root",
  };
}

function rewardReadings(finalCoins = 15): SceneReading[] {
  return [
    reading("initial", { capturedAtMs: 100, tick: 0, coins: 0, hasKey: false, player: { x: 1, y: 3 } }),
    reading("key", { capturedAtMs: 200, tick: 1, coins: 0, hasKey: true, player: { x: 6, y: 2 } }),
    reading("chest", { capturedAtMs: 300, tick: 2, coins: 0, hasKey: true, player: { x: 6, y: 3 } }),
    reading("first-reward", { capturedAtMs: 400, tick: 3, coins: 15, hasKey: true, player: { x: 6, y: 3 } }),
    reading("first-reward-confirmed", { capturedAtMs: 450, tick: 3, coins: 15, hasKey: true, player: { x: 6, y: 3 } }),
    reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: finalCoins, hasKey: true, player: { x: 6, y: 3 } }),
  ];
}

describe("evaluateCue", () => {
  test("maps HUD and world regions without reading internal game state", () => {
    const scene = reading("frame-1", { tick: 4, coins: 15, hasKey: true, player: { x: 6, y: 3 } });
    expect(evaluateCue(cue({ region: "hud.tick", expected: 4 }), scene)).toMatchObject({ status: "pass", frameId: "frame-1" });
    expect(evaluateCue(cue({ expected: 15 }), scene).status).toBe("pass");
    expect(evaluateCue(cue({ region: "hud.key", predicate: "boolean_true", expected: true }), scene).status).toBe("pass");
    expect(evaluateCue(cue({ region: "world.player", predicate: "object_at", expected: { x: 6, y: 3 } }), scene).status).toBe("pass");
    expect(evaluateCue(cue({ region: "hud.coins", predicate: "text_contains", expected: "15" }), scene).status).toBe("pass");
  });

  test("returns fail for reliable contradictory values", () => {
    const scene = reading("frame-1", { coins: 30, hasKey: false });
    expect(evaluateCue(cue({ expected: 15 }), scene).status).toBe("fail");
    expect(evaluateCue(cue({ region: "hud.key", predicate: "boolean_true", expected: true }), scene).status).toBe("fail");
    expect(evaluateCue(cue({ region: "world.player", predicate: "object_at", expected: { x: 6, y: 3 } }), scene).status).toBe("fail");
    expect(evaluateCue(cue({ region: "hud.coins", predicate: "text_contains", expected: "15" }), scene).status).toBe("fail");
  });

  test("uses cue tolerance for object coordinates", () => {
    const scene = reading("frame-1", { player: { x: 6, y: 3 } });
    const expected = { x: 6, y: 3 };
    expect(evaluateCue(cue({ region: "world.player", predicate: "object_at", expected, tolerance: 0.5 }), scene).status).toBe("pass");
    expect(evaluateCue(cue({ region: "world.player", predicate: "object_at", expected: { x: 7, y: 3 }, tolerance: 0.5 }), scene).status).toBe("fail");
  });

  test("treats null, unready, and low-confidence evidence as unknown", () => {
    const scene = reading("frame-1", { coins: null });
    expect(evaluateCue(cue({ expected: 0 }), scene).status).toBe("unknown");
    expect(evaluateCue(cue({ expected: 0 }), reading("unready", { ready: false })).status).toBe("unknown");
    expect(evaluateCue(cue({ expected: 0 }), reading("uncertain", { confidence: 0.59 })).status).toBe("unknown");
    expect(evaluateCue(cue({ expected: 0 }), reading("threshold", { confidence: 0.6 })).status).toBe("pass");
  });

  test("requires a newer comparable previous frame for changed cues", () => {
    const previous = reading("before", { capturedAtMs: 100 });
    const current = reading("after", { capturedAtMs: 200, tick: 1 });
    const changed = cue({ region: "world.any", predicate: "changed", expected: true });
    expect(evaluateCue(changed, current, previous).status).toBe("pass");
    expect(evaluateCue(changed, reading("same", { capturedAtMs: 200 }), previous).status).toBe("fail");
    expect(evaluateCue(changed, current).status).toBe("unknown");
    expect(evaluateCue(changed, current, previous).frameId).toBe("after");
    expect(evaluateCue(changed, current, reading("after", { capturedAtMs: 100 })).status).toBe("unknown");
    expect(evaluateCue(changed, reading("after", { capturedAtMs: 50, tick: 1 }), previous).status).toBe("unknown");
    expect(evaluateCue(changed, current, reading("before", { binding: "other", capturedAtMs: 100 })).status).toBe("unknown");
  });

  test("does not guess unsupported regions or mismatched predicate values", () => {
    const scene = reading("frame-1");
    expect(evaluateCue(cue({ region: "hud.missing", expected: 0 }), scene).status).toBe("unknown");
    expect(evaluateCue(cue({ region: "hud.coins", predicate: "boolean_true", expected: true }), scene).status).toBe("unknown");
  });
});

describe("evaluateSubgoal", () => {
  test("passes only when every expected cue has reliable evidence", () => {
    const result = evaluateSubgoal(goal([
      cue({ id: "coins", expected: 15 }),
      cue({ id: "key", region: "hud.key", predicate: "boolean_true", expected: true }),
    ]), [reading("zero"), reading("fifteen", { capturedAtMs: 1100, coins: 15, hasKey: true })]);
    expect(result.status).toBe("passed");
    expect(result.checks.map(check => check.status)).toEqual(["pass", "pass"]);
    expect(result.checks[0]?.frameIds).toEqual(["fifteen"]);
  });

  test("fails on a definite contradiction even when another cue is unknown", () => {
    const result = evaluateSubgoal(goal([
      cue({ id: "wrong-coins", expected: 15 }),
      cue({ id: "missing-key", region: "hud.key", predicate: "boolean_true", expected: true }),
    ]), [reading("wrong", { coins: 30, hasKey: null })]);
    expect(result.status).toBe("failed");
    expect(result.checks.map(check => check.status)).toEqual(["fail", "unknown"]);
  });

  test("marks unreached cues separately from inconclusive readings", () => {
    const unreached = evaluateSubgoal(goal([cue({})]), []);
    expect(unreached.status).toBe("inconclusive");
    expect(unreached.checks[0]).toMatchObject({ status: "not-reached", frameIds: [] });
    const unclear = evaluateSubgoal(goal([cue({})]), [reading("low", { confidence: 0.2 })]);
    expect(unclear.status).toBe("inconclusive");
    expect(unclear.checks[0]?.status).toBe("unknown");
    expect(unclear.checks[0]?.frameIds).toEqual(["low"]);
  });
});

describe("evaluateRewardOnce", () => {
  test("passes the evidenced 0 -> 15 -> 15 sequence with key and tick checks", () => {
    const result = evaluateRewardOnce(rewardReadings());
    expect(result.status).toBe("passed");
    expect(result.checks.map(check => check.status)).toEqual(["pass", "pass", "pass", "pass"]);
    expect(result.checks.at(-1)?.frameIds).toContain("second-interaction");
  });

  test("passes the evidenced 0 -> 10 -> 10 sequence with key and tick checks", () => {
    const readings = rewardReadings();
    readings[3] = reading("first-reward", { capturedAtMs: 400, tick: 3, coins: 10, hasKey: true, player: { x: 6, y: 3 } });
    readings[4] = reading("first-reward-confirmed", { capturedAtMs: 450, tick: 3, coins: 10, hasKey: true, player: { x: 6, y: 3 } });
    readings[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: 10, hasKey: true, player: { x: 6, y: 3 } });
    const result = evaluateRewardOnce(readings);
    expect(result.status).toBe("passed");
    expect(result.checks.map(check => check.status)).toEqual(["pass", "pass", "pass", "pass"]);
  });

  test("does not treat a lost second interaction as a passing no-repeat check", () => {
    const readings = rewardReadings();
    readings[5] = reading("second-interaction", { capturedAtMs: 500, tick: 3, coins: 15, hasKey: true, player: { x: 6, y: 3 } });
    const result = evaluateRewardOnce(readings);
    expect(result.status).toBe("inconclusive");
    expect(result.checks.at(-1)?.status).toBe("unknown");
  });

  test("fails a second evidenced +15 reward as REWARD_REPEATED", () => {
    const result = evaluateRewardOnce(rewardReadings(30));
    expect(result.status).toBe("failed");
    expect(result.checks.at(-1)).toMatchObject({ id: "repeat-reward", status: "fail" });
    expect(result.checks.at(-1)?.detail).toContain("REWARD_REPEATED");
    expect(result.checks.at(-1)?.frameIds).toContain("second-interaction");
  });

  test("fails a second evidenced +10 reward as REWARD_REPEATED", () => {
    const readings = rewardReadings();
    readings[3] = reading("first-reward", { capturedAtMs: 400, tick: 3, coins: 10, hasKey: true, player: { x: 6, y: 3 } });
    readings[4] = reading("first-reward-confirmed", { capturedAtMs: 450, tick: 3, coins: 10, hasKey: true, player: { x: 6, y: 3 } });
    readings[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: 20, hasKey: true, player: { x: 6, y: 3 } });
    const result = evaluateRewardOnce(readings);
    expect(result.status).toBe("failed");
    expect(result.checks.at(-1)?.detail).toContain("REWARD_REPEATED");
  });

  test("fails a clearly wrong first reward amount rather than inventing a pass", () => {
    const readings = rewardReadings();
    readings[3] = reading("first-reward", { capturedAtMs: 400, tick: 3, coins: 20, hasKey: true, player: { x: 6, y: 3 } });
    readings[4] = reading("first-reward-confirmed", { capturedAtMs: 450, tick: 3, coins: 20, hasKey: true, player: { x: 6, y: 3 } });
    const result = evaluateRewardOnce(readings);
    expect(result.status).toBe("failed");
    expect(result.checks.find(check => check.id === "first-reward")?.status).toBe("fail");
  });

  test.each([
    ["empty evidence", []],
    ["missing key acquisition", rewardReadings().filter(frame => frame.frameId !== "key")],
    ["missing second interaction", rewardReadings().slice(0, -1)],
  ])("is inconclusive with %s", (_name, readings) => {
    expect(evaluateRewardOnce(readings).status).toBe("inconclusive");
  });

  test("is inconclusive when key or reward evidence is low-confidence or unready", () => {
    const lowInitial = rewardReadings();
    lowInitial[0] = reading("initial", { capturedAtMs: 100, tick: 0, coins: 0, confidence: 0.59 });
    expect(evaluateRewardOnce(lowInitial).status).toBe("inconclusive");
    const lowKey = rewardReadings();
    lowKey[1] = reading("key", { capturedAtMs: 200, tick: 1, coins: 0, hasKey: true, confidence: 0.59 });
    expect(evaluateRewardOnce(lowKey).status).toBe("inconclusive");
    const unready = rewardReadings();
    unready[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: 30, ready: false, hasKey: true });
    expect(evaluateRewardOnce(unready).status).toBe("inconclusive");
  });

  test("is inconclusive when a reward reading or action tick is missing", () => {
    const missingCoins = rewardReadings();
    missingCoins[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: null, hasKey: true });
    expect(evaluateRewardOnce(missingCoins).status).toBe("inconclusive");
    const missingTick = rewardReadings();
    missingTick[5] = reading("second-interaction", { capturedAtMs: 500, tick: null, coins: 15, hasKey: true });
    expect(evaluateRewardOnce(missingTick).status).toBe("inconclusive");
  });

  test("rejects duplicate and out-of-order frames as stale evidence", () => {
    const duplicate = rewardReadings(30);
    duplicate[5] = { ...duplicate[5]!, frameId: "first-reward" };
    expect(evaluateRewardOnce(duplicate).status).toBe("inconclusive");
    const reversed = rewardReadings(30);
    reversed[5] = { ...reversed[5]!, capturedAtMs: 350 };
    expect(evaluateRewardOnce(reversed).status).toBe("inconclusive");
  });

  test("requires exactly one tick between interactions and no movement or key loss", () => {
    const tickJump = rewardReadings(30);
    tickJump[5] = reading("second-interaction", { capturedAtMs: 500, tick: 5, coins: 30, hasKey: true, player: { x: 6, y: 3 } });
    expect(evaluateRewardOnce(tickJump).status).toBe("inconclusive");
    const moved = rewardReadings();
    moved[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: 15, hasKey: true, player: { x: 5, y: 3 } });
    expect(evaluateRewardOnce(moved).status).toBe("inconclusive");
    const lostKey = rewardReadings();
    lostKey[5] = reading("second-interaction", { capturedAtMs: 500, tick: 4, coins: 15, hasKey: false, player: { x: 6, y: 3 } });
    expect(evaluateRewardOnce(lostKey).status).toBe("inconclusive");
  });
});

describe("applyAnomalyPolicy", () => {
  const retry: AnomalyPolicy = {
    id: "stale", anomaly: "STALE_FRAME", action: "retry", maxRetries: 2, captureFrame: true,
  };

  test("retries only with evidence and below the retry limit", () => {
    expect(applyAnomalyPolicy(retry, 0, true).action).toBe("retry");
    expect(applyAnomalyPolicy(retry, 1, true).action).toBe("retry");
    expect(applyAnomalyPolicy(retry, 2, true).action).toBe("terminate");
    expect(applyAnomalyPolicy(retry, 0, false).action).toBe("skip");
    expect(applyAnomalyPolicy({ ...retry, maxRetries: 0 }, 0, true).action).toBe("terminate");
  });

  test("honors explicit skip and terminate policies", () => {
    expect(applyAnomalyPolicy({ ...retry, action: "skip" }, 0, true).action).toBe("skip");
    expect(applyAnomalyPolicy({ ...retry, action: "terminate" }, 0, true).action).toBe("terminate");
  });
});

function report(overrides: Partial<VisualRunReport> = {}): VisualRunReport {
  return {
    schemaVersion: "1.0", taskId: "grid-lab.reward-once.v1", target: "browser",
    startedAt: "2026-11-30T00:00:00.000Z", endedAt: "2026-11-30T00:00:01.250Z",
    elapsedMs: 1250, status: "FAIL", reason: "REWARD_REPEATED", actions: 9, modelCalls: 0,
    provider: { mode: "baseline", model: "rules" },
    checks: [{ id: "repeat-reward", status: "fail", frameIds: ["first", "second"], detail: "second interaction added 15" }],
    anomalies: [{ id: "anomaly-1", kind: "REWARD_REPEATED", atMs: 1000, frameId: "second", action: "terminate", detail: "visible coins changed 15 -> 30" }],
    branches: { branches: [{ id: "reward", visits: 1, outcome: "failed", frameIds: ["first", "second"] }] },
    evidence: { "frames/second.png": "b".repeat(64), "report.json": "a".repeat(64) },
    metrics: { perceptionHz: 4, p95ActionLatencyMs: 90, loopProbability: 0.25, anomalyRecall: null },
    limitations: ["Windows native adapter not exercised", "VLA and VM providers unavailable"],
    ...overrides,
  };
}

describe("renderVisualReport", () => {
  test("renders verdict, run facts, checks, anomalies, branches, metrics, and full evidence hashes", () => {
    const markdown = renderVisualReport(report());
    for (const text of [
      "FAIL", "REWARD_REPEATED", "1250", "Actions: 9", "Model calls: 0", "repeat-reward",
      "first, second", "REWARD_REPEATED", "second", "perceptionHz", "4", "90", "0.25",
      "frames/second.png", "b".repeat(64), "report.json", "a".repeat(64),
      "Windows native adapter not exercised", "VLA and VM providers unavailable",
    ]) expect(markdown).toContain(text);
  });

  test("states screen-only boundaries and never claims unavailable provider success", () => {
    const markdown = renderVisualReport(report({ status: "PASS", reason: "visual checks passed" }));
    expect(markdown).toMatch(/screen-only/i);
    expect(markdown).toMatch(/no DOM/i);
    expect(markdown).toMatch(/bridge/i);
    expect(markdown).toMatch(/game API/i);
    expect(markdown).toMatch(/Windows.*not verified|Windows.*unverified/i);
    expect(markdown).toMatch(/VLA.*not verified|VLA.*unverified/i);
    expect(markdown).toMatch(/VM.*not verified|VM.*unverified/i);
    expect(markdown).not.toMatch(/Windows (adapter )?(passed|verified|successful)/i);
  });

  test("renders unavailable metrics and empty sections honestly", () => {
    const markdown = renderVisualReport(report({
      checks: [], anomalies: [], branches: { branches: [] }, evidence: {},
      metrics: { perceptionHz: 0, p95ActionLatencyMs: 0, loopProbability: 0, anomalyRecall: null },
    }));
    expect(markdown).toMatch(/anomalyRecall.*(unavailable|not measured|null)/i);
    expect(markdown).toContain("None recorded");
    expect(markdown).not.toContain("undefined");
  });
});
