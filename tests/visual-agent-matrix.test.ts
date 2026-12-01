import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { VisualRunReport } from "../packages/protocol/src/visual-agent.ts";
import {
  planVisualMatrix,
  runVisualMatrix,
  wilsonInterval,
  type VisualMatrixRunPlan,
} from "../packages/runner/src/visual-agent/matrix.ts";
import type { SeedPlan } from "../packages/runner/src/visual-agent/profile.ts";
import type { RunVisualEpisodeOptions } from "../packages/runner/src/visual-agent/runtime.ts";

const roots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "playranger-visual-matrix-"));
  roots.push(root);
  return root;
}

function reportFor(
  plan: VisualMatrixRunPlan,
  overrides: Partial<VisualRunReport> & { initialFrameSha256?: string } = {},
): VisualRunReport {
  const defective = plan.fixture !== "normal";
  const defectCode = plan.gameId === "grid-lab" ? "REWARD_REPEATED" : "DUPLICATE_SUBMIT_REWARDED";
  const status = overrides.status ?? (defective ? "FAIL" : "PASS");
  return {
    schemaVersion: "1.0",
    taskId: `matrix-${plan.gameId}-${plan.seed}-${plan.arm}`,
    target: `${plan.gameId}:fake`,
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(1000).toISOString(),
    elapsedMs: 1000,
    status,
    reason: status === "FAIL" ? defectCode : status === "PASS" ? "verified" : "provider failure",
    actions: 3,
    attempts: 3,
    illegalActions: 0,
    modelCalls: plan.arm === "vlm" ? 2 : 0,
    provider: {
      mode: plan.arm === "vlm" ? "local-model" : "baseline",
      model: plan.arm === "vlm" ? "vision-test" : "profile-rule-baseline",
    },
    checks: defective
      ? [{ id: "defect", status: status === "FAIL" ? "fail" : "unknown", frameIds: [], detail: defectCode }]
      : [{ id: "normal", status: status === "PASS" ? "pass" : "fail", frameIds: [], detail: "normal" }],
    anomalies: [],
    branches: { branches: [] },
    evidence: {},
    metrics: {
      perceptionHz: 1,
      p95ActionLatencyMs: 10,
      loopProbability: 0,
      anomalyRecall: null,
      p95PlanningLatencyMs: plan.arm === "vlm" ? 200 : 2,
    },
    limitations: [],
    gameId: plan.gameId,
    profileVersion: plan.gameId === "grid-lab" ? "grid-lab-v1" : "signal-sort-v1",
    seed: plan.seed,
    fixture: plan.fixture,
    arm: plan.arm,
    initialFrameSha256: "a".repeat(64),
    layoutSha256: "b".repeat(64),
    ...(plan.arm === "vlm" ? {
      modelUsage: {
        calls: 2, successes: 2, failures: 0, timeouts: 0, aborts: 0,
        promptTokens: 100, completionTokens: 20, totalTokens: 120,
        planningLatencyP95Ms: 200,
      },
      cost: { estimatedUsd: null, reason: "LOCAL_HARDWARE_NOT_METERED" as const },
    } : {}),
    ...overrides,
  };
}

async function writeFakeEvidence(outputDir: string, report: VisualRunReport): Promise<void> {
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  await writeFile(join(outputDir, "manifest.json"), `${JSON.stringify({
    schemaVersion: "1.0",
    files: [],
    frames: [],
    actionCount: report.actions,
    frameCount: 0,
    framesTruncated: false,
    droppedFrameCount: 0,
    droppedFrames: [],
  }, null, 2)}\n`, { flag: "wx" });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("visual matrix planning", () => {
  test("plans the default 2 x 12 x 2 matrix with frozen budgets and parity fixtures", () => {
    const plan = planVisualMatrix({ outputDir: "runs/matrix" });
    expect(plan.runs).toHaveLength(48);
    expect(plan.runs.filter(run => run.fixture === "normal")).toHaveLength(24);
    expect(plan.runs.filter(run => run.fixture !== "normal")).toHaveLength(24);
    expect(plan.runs.every(run => run.maxActions === 24 && run.maxFrames === 200 && run.timeoutMs === 300000)).toBe(true);
    expect(plan.runs.filter(run => run.gameId === "grid-lab").every(run => run.fixture === (run.seed % 2 === 0 ? "normal" : "duplicate-reward"))).toBe(true);
    expect(plan.runs.filter(run => run.gameId === "signal-sort").every(run => run.fixture === (run.seed % 2 === 0 ? "normal" : "duplicate-submit"))).toBe(true);
    expect(plan.runs[0]).toMatchObject({
      gameId: "grid-lab", seed: 1, fixture: "duplicate-reward", arm: "baseline",
      path: "runs/grid-lab/seed-01/duplicate-reward/baseline",
    });
    expect(plan.runs[1]).toMatchObject({ gameId: "grid-lab", seed: 1, arm: "vlm" });
    expect(plan.runs[2]).toMatchObject({ gameId: "grid-lab", seed: 2, arm: "vlm" });
    expect(plan.runs[3]).toMatchObject({ gameId: "grid-lab", seed: 2, arm: "baseline" });
    expect(plan.runs.at(-1)?.path).toBe("runs/signal-sort/seed-12/normal/baseline");
  });

  test("rejects duplicate or out-of-range seeds, unknown games, and duplicate arms", () => {
    expect(() => planVisualMatrix({ outputDir: "runs/m", seeds: [1, 1] })).toThrow("VISUAL_MATRIX_SEEDS_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", seeds: [0] })).toThrow("VISUAL_MATRIX_SEEDS_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", seeds: [1.5] })).toThrow("VISUAL_MATRIX_SEEDS_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", seeds: [10000] })).toThrow("VISUAL_MATRIX_SEEDS_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", seeds: [] })).toThrow("VISUAL_MATRIX_SEEDS_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", games: ["grid-lab", "grid-lab"] })).toThrow("VISUAL_MATRIX_GAMES_INVALID");
    expect(() => planVisualMatrix({ outputDir: "runs/m", arms: ["baseline", "baseline"] })).toThrow("VISUAL_MATRIX_ARMS_INVALID");
  });

  test("computes exact Wilson 95% intervals from numerators and denominators", () => {
    expect(wilsonInterval(6, 6)).toMatchObject({ successes: 6, total: 6, rate: 1 });
    expect(wilsonInterval(6, 6).lower).toBeCloseTo(0.6097, 4);
    expect(wilsonInterval(6, 6).upper).toBe(1);
    expect(wilsonInterval(0, 6).lower).toBe(0);
    expect(wilsonInterval(0, 6).upper).toBeCloseTo(0.3903, 4);
    expect(wilsonInterval(1, 2).lower).toBeCloseTo(0.0945, 4);
    expect(wilsonInterval(1, 2).upper).toBeCloseTo(0.9055, 4);
    expect(wilsonInterval(0, 0)).toMatchObject({ successes: 0, total: 0, rate: null, lower: null, upper: null });
  });
});

describe("visual matrix execution", () => {
  test("runs pairs serially, records provider failures, and aggregates exact counts", async () => {
    const outputDir = await temporaryRoot();
    const calls: VisualMatrixRunPlan[] = [];
    const report = await runVisualMatrix({
      outputDir,
      games: ["signal-sort"],
      seeds: [1, 2],
      arms: ["baseline", "vlm"],
      provider: { provider: { mode: "local-model", model: "vision-test" }, structured: vi.fn() },
      episodeRunner: async (options: RunVisualEpisodeOptions) => {
        const seed = options.seedPlan.seed;
        const fixture = options.seedPlan.fixture;
        const arm = options.arm;
        const plan = planVisualMatrix({ outputDir, games: ["signal-sort"], seeds: [1, 2], arms: ["baseline", "vlm"] })
          .runs.find(run => run.seed === seed && run.arm === arm && run.fixture === fixture)!;
        calls.push(plan);
        const next = arm === "vlm" && seed === 1
          ? reportFor(plan, {
            status: "INCONCLUSIVE", reason: "MODEL_PROVIDER_FAILURE: offline", modelCalls: 0,
            checks: [], modelUsage: undefined, cost: undefined,
          })
          : reportFor(plan);
        await writeFakeEvidence(options.outputDir, next);
        return next;
      },
    });

    expect(calls.map(run => `${run.seed}:${run.arm}`)).toEqual([
      "1:baseline", "1:vlm", "2:vlm", "2:baseline",
    ]);
    expect(report.executedRuns).toBe(4);
    expect(report.resumedRuns).toBe(0);
    expect(report.pairs).toHaveLength(2);
    expect(report.pairs.every(pair => pair.status === "valid")).toBe(true);
    expect(report.incompletePairs).toBe(0);
    expect(report.invalidPairs).toBe(0);

    const baseline = report.runs.find(run => run.arm === "baseline" && run.seed === 1)!;
    expect(baseline).toMatchObject({
      status: "FAIL", directory: join(outputDir, "runs/signal-sort/seed-01/duplicate-submit/baseline"),
    });
    expect(report.runs.filter(run => run.arm === "baseline").every(run => run.modelCalls === 0)).toBe(true);
    expect(report.runs.find(run => run.arm === "vlm" && run.seed === 1)).toMatchObject({
      status: "INCONCLUSIVE", modelCalls: 0,
    });

    expect(report.summary.baseline.qaSuccess).toMatchObject({ successes: 2, total: 2 });
    expect(report.summary.baseline.taskCompletion).toMatchObject({ successes: 1, total: 1 });
    expect(report.summary.baseline.defectDetection).toMatchObject({ successes: 1, total: 1 });
    expect(report.summary.vlm.qaSuccess).toMatchObject({ successes: 1, total: 2 });
    expect(report.summary.vlm.defectDetection).toMatchObject({ successes: 0, total: 1 });
    expect(report.summary.vlm.falsePositive).toMatchObject({ successes: 0, total: 1 });
    expect(report.summary.vlm.modelCalls).toBe(2);
    expect(report.summary.vlm.estimatedUsd).toBeNull();
    expect(report.summary.vlm.costReason).toBe("LOCAL_HARDWARE_NOT_METERED");

    const matrix = JSON.parse(await readFile(join(outputDir, "matrix.json"), "utf8"));
    const summary = JSON.parse(await readFile(join(outputDir, "summary.json"), "utf8"));
    const markdown = await readFile(join(outputDir, "summary.md"), "utf8");
    expect(matrix.runs).toHaveLength(4);
    expect(summary.validPairs).toBe(2);
    expect(markdown).toContain("Wilson 95%");
    expect(markdown).toContain("| baseline |");
  });

  test("marks pairs with mismatched initial frame hashes invalid and excludes them from effect metrics", async () => {
    const outputDir = await temporaryRoot();
    const report = await runVisualMatrix({
      outputDir,
      games: ["signal-sort"],
      seeds: [1],
      arms: ["baseline", "vlm"],
      episodeRunner: async options => {
        const plan = planVisualMatrix({ outputDir, games: ["signal-sort"], seeds: [1] })
          .runs.find(run => run.arm === options.arm)!;
        const next = reportFor(plan, options.arm === "vlm" ? { initialFrameSha256: "c".repeat(64) } : {});
        await writeFakeEvidence(options.outputDir, next);
        return next;
      },
    });
    expect(report.pairs).toHaveLength(1);
    expect(report.pairs[0]).toMatchObject({ status: "invalid", reason: "INVALID_PAIR" });
    expect(report.validPairs).toBe(0);
    expect(report.invalidPairs).toBe(1);
    expect(report.summary.baseline.qaSuccess.total).toBe(0);
    expect(report.summary.vlm.qaSuccess.rate).toBeNull();
  });

  test("refuses to overwrite by default and only reuses completed runs with explicit resume", async () => {
    const outputDir = await temporaryRoot();
    let executions = 0;
    const run = async (resume: boolean, shouldExecute: boolean) => runVisualMatrix({
      outputDir,
      games: ["signal-sort"],
      seeds: [2],
      arms: ["baseline", "vlm"],
      resume,
      episodeRunner: async options => {
        if (!shouldExecute) throw new Error("SHOULD_NOT_EXECUTE");
        executions += 1;
        const plan = planVisualMatrix({ outputDir, games: ["signal-sort"], seeds: [2] })
          .runs.find(item => item.arm === options.arm)!;
        const next = reportFor(plan);
        await writeFakeEvidence(options.outputDir, next);
        return next;
      },
    });
    const first = await run(false, true);
    expect(first.executedRuns).toBe(2);
    await expect(run(false, true)).rejects.toThrow("VISUAL_MATRIX_OUTPUT_EXISTS");
    const resumed = await run(true, false);
    expect(executions).toBe(2);
    expect(resumed.executedRuns).toBe(0);
    expect(resumed.resumedRuns).toBe(2);
    expect(resumed.pairs.every(pair => pair.status === "valid")).toBe(true);
  });

  test("resolves each game's own default local page when no base URL is given", async () => {
    const outputDir = await temporaryRoot();
    const seen = new Map<string, string | undefined>();
    const report = await runVisualMatrix({
      outputDir,
      games: ["grid-lab", "signal-sort"],
      seeds: [2],
      arms: ["baseline"],
      episodeRunner: async options => {
        seen.set(options.profile.id, options.baseUrl);
        const plan = planVisualMatrix({ outputDir, games: ["grid-lab", "signal-sort"], seeds: [2], arms: ["baseline"] })
          .runs.find(run => run.gameId === options.profile.id && run.arm === options.arm)!;
        const next = reportFor(plan);
        await writeFakeEvidence(options.outputDir, next);
        return next;
      },
    });
    expect(report.executedRuns).toBe(2);
    expect(seen.get("grid-lab")).toBe("http://127.0.0.1:4317/");
    expect(seen.get("signal-sort")).toBe("http://127.0.0.1:4317/examples/web-onboarding/signal-sort.html");
  });

  test("an explicit base URL override wins for every game", async () => {
    const outputDir = await temporaryRoot();
    const seen = new Map<string, string | undefined>();
    await runVisualMatrix({
      outputDir,
      games: ["grid-lab", "signal-sort"],
      seeds: [2],
      arms: ["baseline"],
      baseUrl: "http://127.0.0.1:9999/custom-page",
      episodeRunner: async options => {
        seen.set(options.profile.id, options.baseUrl);
        const plan = planVisualMatrix({ outputDir, games: ["grid-lab", "signal-sort"], seeds: [2], arms: ["baseline"] })
          .runs.find(run => run.gameId === options.profile.id && run.arm === options.arm)!;
        const next = reportFor(plan);
        await writeFakeEvidence(options.outputDir, next);
        return next;
      },
    });
    expect(seen.get("grid-lab")).toBe("http://127.0.0.1:9999/custom-page");
    expect(seen.get("signal-sort")).toBe("http://127.0.0.1:9999/custom-page");
  });
});
