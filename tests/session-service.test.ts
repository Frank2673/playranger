import { describe, expect, test, afterEach, vi } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionService } from "../packages/runner/src/session-service.ts";
import { readArtifact, modelBuildHash } from "../packages/runner/src/artifact.ts";
import { LocalModelClient } from "../packages/runner/src/model-client.ts";
import type { Planner } from "../packages/runner/src/policy.ts";
import { createInitialState, observe } from "../apps/grid-game/src/game/model.ts";
import { envelope } from "../packages/runner/src/oracle.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";

const root = process.cwd();
const request = { gameId: "grid-fixture", targetKind: "test-fixture", provider: "baseline",
  scenario: "duplicate-reward", maxActions: 30, maxModelCalls: 30, maxMs: 5000 };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("记录器与有界控制服务", () => {
  test("真实规则基线自动生成完整包、提交前日志和回放摘要", async () => {
    const output = await mkdtemp(join(tmpdir(), "playraanger-sessions-"));
    const service = new SessionService(root, output);
    const started = await service.start(request);
    const result = await service.wait(started.id);
    expect(result.state).toBe("completed");
    expect(result.outcome).toBe("DEFECT_CONFIRMED");
    expect(result.modelCalls).toBe(0);
    const artifact = await readArtifact(join(output, result.caseId!), await modelBuildHash(root));
    expect(artifact.initial.rng.kind).toBe("not_applicable");
    expect(artifact.steps).toHaveLength(4);
    const submitted = (await readFile(join(output, started.id, "submitted.jsonl"), "utf8")).trim().split("\n");
    expect(submitted).toHaveLength(4);
    const completion = JSON.parse(await readFile(join(output, started.id, "completion.json"), "utf8"));
    expect(completion.replay.reproduced).toBe(true);
    expect(completion.defect.kind).toBe("disclosed-fixture-defect");
    expect(completion.automaticRepair).toBe(false);
    await service.close();
  });
  test("没有模型配置时拒绝启动，不生成基线伪成果", async () => {
    vi.stubEnv("PLAYRANGER_MODEL_URL", "");
    vi.stubEnv("PLAYRANGER_MODEL", "");
    const output = await mkdtemp(join(tmpdir(), "playraanger-no-model-"));
    const service = new SessionService(root, output);
    await expect(service.start({ ...request, provider: "model" })).rejects.toThrow("MODEL_NOT_CONFIGURED");
    expect(service.list()).toEqual([]);
  });
  test("只允许一个任务，取消后保留证据，模型替身不是 AI 实测", async () => {
    vi.stubEnv("PLAYRANGER_MODEL_URL", "http://localhost:30000/v1");
    vi.stubEnv("PLAYRANGER_MODEL", "cancel-test-double");
    const output = await mkdtemp(join(tmpdir(), "playraanger-cancel-"));
    const factory = (): Planner => ({
      provider: { mode: "local-model", model: "cancel-test-double" },
      plan: (_observation, _history, signal) => new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
    });
    const service = new SessionService(root, output, factory);
    const item = await service.start({ ...request, provider: "model" });
    await expect(service.start(request)).rejects.toThrow("SESSION_BUSY");
    service.cancel(item.id);
    const done = await service.wait(item.id);
    expect(done.state).toBe("cancelled");
    expect(done.actions).toBe(0);
    expect(done.caseId).not.toBeNull();
    await service.close();
  });
  test("第二次模型请求含真实动作反馈而不是只含旧计划（传输替身）", async () => {
    const game = new GameSession(createInitialState());
    const before = game.observe();
    const transition = game.act(envelope({ command: "move_east", targetId: null }, before.stateId, 1));
    vi.stubGlobal("fetch", async (_url: URL, options: RequestInit) => {
      const body = JSON.parse(options.body as string);
      const input = JSON.parse(body.messages[1].content);
      expect(input.recentOutcomes[0].events[0].type).toBe("moved");
      expect(input.recentOutcomes[0].position.x).toBe(2);
      expect(input.recentOutcomes[0].stateId).toBe(game.observe().stateId);
      expect(input.recentOutcomes[0].scenario).toBeUndefined();
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        action: game.observe().legalActions[0], reason: "test", evidenceStateId: game.observe().stateId,
      }) } }] });
    });
    const client = new LocalModelClient({ baseUrl: "http://localhost:30000/v1", model: "test-double" });
    client.observeTransition(before, transition, game.observe());
    await client.plan(observe(game.inspect()), []);
  });
  test("控制服务接通 L3，独立保存两轮证据且总预算不翻倍（策略替身）", async () => {
    vi.stubEnv("PLAYRANGER_MODEL_URL", "http://localhost:30000/v1");
    vi.stubEnv("PLAYRANGER_MODEL", "strategy-test-double");
    const output = await mkdtemp(join(tmpdir(), "playraanger-strategy-"));
    const notes: string[] = [];
    const service = new SessionService(root, output, () => ({
      provider: { mode: "local-model", model: "strategy-test-double" },
      feedback: event => { notes.push(event.level); },
      plan: async observation => ({ action: { command: "wait", targetId: null, durationTicks: 1 },
        evidenceStateId: observation.stateId, reason: "test double waits" }),
    }));
    try {
      const started = await service.start({ ...request, provider: "model", scenario: "normal", maxActions: 6, maxModelCalls: 6 });
      const done = await service.wait(started.id);
      expect(done.caseIds).toHaveLength(2);
      expect(done.rounds).toBe(2);
      expect(done.actions).toBe(6);
      expect(done.modelCalls).toBe(6);
      expect(notes).toContain("L3");
      expect(done.events.some(event => event.type === "recovery" && event.detail.startsWith("L3"))).toBe(true);
      const hash = await modelBuildHash(root);
      const first = await readArtifact(join(output, done.caseIds[0]!), hash);
      const second = await readArtifact(join(output, done.caseIds[1]!), hash);
      expect(first.initial.state.episodeId).not.toBe(second.initial.state.episodeId);
      const journal = JSON.parse(await readFile(join(output, started.id, "round-2", "initial_state.json"), "utf8"));
      expect(journal).toEqual(second.initial);
      expect(done.caseId).toBe(done.caseIds[1]);
    } finally { await service.close(); }
  });
});
