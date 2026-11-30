import { describe, expect, test, vi } from "vitest";
import * as z from "zod";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PilotPlanSchema, checkPilotFacts, type PilotSnapshot } from "../packages/protocol/src/pilot.ts";
import { canonical } from "../packages/protocol/src/index.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import { runPilotEvaluation } from "../packages/runner/src/pilot-evaluation.ts";
import { installPilotBridge, type PilotBridge } from "../packages/sdk-web/src/pilot.ts";
import type { PilotDriver } from "../packages/runner/src/pilot-browser.ts";
import type { SGLangPreflight } from "../packages/runner/src/preflight.ts";

function planFixture() {
  return PilotPlanSchema.parse({ version: "pilot-0.1", target: { projectId: "test-only", buildId: "fixture-build", kind: "test-fixture", url: "http://127.0.0.1:4500/" },
    authorization: { status: "granted", reference: "fixture-only", approvedAt: new Date(Date.now() - 10000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(), rightsConfirmed: true, syntheticDataOnly: true, browserExecution: true, modelDataSharing: true },
    dataScope: { allowedFacts: ["done", "coins"], allowedActions: ["finish"] },
    budgetPerArm: { maxActions: 2, maxModelCalls: 2, maxMs: 1000, maxTokensPerCall: 100 },
    paths: ["start", "reward", "restart"].map(id => ({ id, objective: "Synthetic test only", baselinePriority: ["finish"],
      goal: [{ id: "done", fact: "done", op: "eq", value: true }], invariants: [{ id: "coins", fact: "coins", op: "lte", value: 10 }] })),
  });
}
function snapshot(done = false, observationId = "obs-0"): PilotSnapshot {
  return { version: "pilot-0.1", projectId: "test-only", buildId: "fixture-build", observationId, checkpointId: "test-checkpoint",
    paused: true, rng: { kind: "not_applicable", seed: null }, facts: { done, coins: 0 },
    legalActions: done ? [] : [{ id: "finish", label: "Finish fixture" }], terminal: done };
}
const preflight = vi.fn(async (): Promise<SGLangPreflight> => ({ checkedAt: new Date().toISOString(), status: "ready", checks: [],
  requestedModel: "test-double", servedModels: ["test-double"], generationModelReported: true,
  backend: "sglang-native-api-reported", hardware: "not_verified", smokeActionValid: true }));
const options = { baseUrl: "http://127.0.0.1:9999/v1", model: "test-double" };
const root = () => mkdtemp(join(tmpdir(), "playraanger-pilot-"));
function drivers(extra?: { mismatch?: boolean; closeFails?: boolean; privateFact?: boolean }) {
  let count = 0;
  const act = vi.fn();
  const open = vi.fn(async (): Promise<PilotDriver> => {
    const index = count++;
    let state = snapshot();
    if (extra?.mismatch && index === 1) state.facts.coins = 1;
    if (extra?.privateFact) state.facts.email = "never-persist-this";
    return { reset: async () => state, capture: async () => ({ snapshot: structuredClone(state), png: Buffer.from("fixture-not-real-png") }),
      act: async command => { act(command); state = snapshot(true, "obs-1"); },
      close: async () => { if (extra?.closeFails) throw new Error("close failed"); } };
  });
  return { open, act };
}
function decide() {
  const calls = vi.fn();
  return { calls, structured: async <T>(schema: z.ZodType<T>): Promise<T> => {
    calls();
    return schema.parse({ actionId: "finish", evidenceObservationId: "obs-0", reason: "Test double, not real inference" });
  } };
}

describe("三路径等预算对照（替身不是模型成绩）", () => {
  test("三条配对，独立初始状态、完整动作、失败也有清单", async () => {
    const plan = planFixture(); const driver = drivers();
    const result = await runPilotEvaluation(await root(), plan, options,
      { ...driver, preflight, client: decide, approvalDigest: sha256(canonical(plan)) });
    expect(result.status).toBe("completed"); expect(result.rows).toHaveLength(6);
    expect(result.rows.every(row => row.actions === 1)).toBe(true);
    expect(result.rows.filter(row => row.arm === "baseline").every(row => row.modelCalls === 0)).toBe(true);
    const summary = JSON.parse(await readFile(join(result.directory, "summary.json"), "utf8"));
    expect(summary).toMatchObject({ realGameExperimentCompleted: false, superiorityClaimed: false, independentlyReproducedDefects: 0 });
    expect(JSON.parse(await readFile(join(result.directory, "start-model", "manifest.json"), "utf8")).files["initial.json"]).toMatch(/^[a-f0-9]{64}$/);
  });
  test("未授权、无服务、已取消不启动浏览器或预检", async () => {
    const plan = planFixture(); const driver = drivers(); const check = vi.fn();
    expect((await runPilotEvaluation(await root(), plan, options, { ...driver, preflight: check })).status).toBe("blocked");
    expect((await runPilotEvaluation(await root(), plan, undefined, { ...driver, preflight: check, approvalDigest: sha256(canonical(plan)) })).status).toBe("blocked");
    expect((await runPilotEvaluation(await root(), plan, options, { ...driver, preflight: check, approvalDigest: sha256(canonical(plan)), signal: AbortSignal.abort() })).status).toBe("blocked");
    expect(check).not.toHaveBeenCalled(); expect(driver.open).not.toHaveBeenCalled();
  });
  test("初始状态不一致禁止第二臂动作，仍保留不一致现场", async () => {
    const plan = planFixture(); const driver = drivers({ mismatch: true }); const client = decide();
    const result = await runPilotEvaluation(await root(), plan, options,
      { ...driver, preflight, client: () => client, approvalDigest: sha256(canonical(plan)) });
    expect(result.status).toBe("incomplete");
    expect(result.rows[1]).toMatchObject({ outcome: "blocked", actions: 0, modelCalls: 0, error: "PILOT_INITIAL_MISMATCH" });
    expect(JSON.parse(await readFile(join(result.directory, "start-model", "initial.json"), "utf8")).facts.coins).toBe(1);
  });
  test("模型失败不退回基线；关闭失败不丢行", async () => {
    const plan = planFixture();
    const result = await runPilotEvaluation(await root(), plan, options, { ...drivers({ closeFails: true }), preflight,
      client: () => ({ structured: async () => { throw new Error("PRIVATE_SERVER_MESSAGE"); } }), approvalDigest: sha256(canonical(plan)) });
    expect(result.rows).toHaveLength(6); expect(result.status).toBe("incomplete");
    expect(result.rows.filter(row => row.arm === "model").every(row => row.actions === 0)).toBe(true);
  });
  test("未批准字段在模型调用及落盘前拒绝", async () => {
    const plan = planFixture(); const client = decide();
    const result = await runPilotEvaluation(await root(), plan, options,
      { ...drivers({ privateFact: true }), preflight, client: () => client, approvalDigest: sha256(canonical(plan)) });
    expect(result.rows.every(row => row.error === "PILOT_DATA_SCOPE_REJECTED")).toBe(true);
    expect(client.calls).not.toHaveBeenCalled();
    expect(await readFile(join(result.directory, "summary.json"), "utf8")).not.toContain("never-persist-this");
  });
  test("缺事实是未验证，不是通过；必须恰好三路径", () => {
    expect(checkPilotFacts(snapshot(), [{ id: "unknown", fact: "missing", op: "eq", value: null }])[0]?.verdict).toBe("unverified");
    expect(PilotPlanSchema.safeParse({ ...planFixture(), paths: [] }).success).toBe(false);
  });
});

describe("游戏方桥接口", () => {
  test("过期和非法动作不会执行游戏钩子，正确动作有回执", async () => {
    const host = {} as { __playrangerPilot: PilotBridge };
    let state = snapshot(); const act = vi.fn(() => { state = snapshot(true, "obs-1"); });
    const uninstall = installPilotBridge(host, { observe: () => state, reset: () => {}, act });
    await expect(host.__playrangerPilot.act({ actionId: "finish", expectedObservationId: "stale" })).rejects.toThrow("PILOT_STALE_OBSERVATION");
    await expect(host.__playrangerPilot.act({ actionId: "delete-files", expectedObservationId: "obs-0" })).rejects.toThrow("PILOT_ACTION_UNAVAILABLE");
    expect(act).not.toHaveBeenCalled();
    expect((await host.__playrangerPilot.act({ actionId: "finish", expectedObservationId: "obs-0" })).terminal).toBe(true);
    uninstall(); expect("__playrangerPilot" in host).toBe(false);
  });
});
