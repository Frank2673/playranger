import { afterEach, describe, expect, test, vi } from "vitest";
import type { ZodType } from "zod";
import {
  ModelUsageSummarySchema,
  type MemoryRecord,
  type SceneReading,
  type VisualFrame,
} from "../packages/protocol/src/index.ts";
import { LocalModelClient, type ModelCallAudit, type ModelMessage } from "../packages/runner/src/model-client.ts";
import type { StructuredProvider } from "../packages/runner/src/visual-agent/model-policy.ts";
import { VlmPlanner } from "../packages/runner/src/visual-agent/vlm-planner.ts";

const TASK = "完成三轮信号匹配，并验证每次提交只计一次分数";
const SUBGOALS = [
  {
    id: "root", description: TASK, expected: [], status: "pending" as const,
    attempts: 0, maxAttempts: 3, parentId: null,
  },
  {
    id: "round-1", description: "完成第一轮", expected: [], status: "pending" as const,
    attempts: 0, maxAttempts: 3, parentId: "root",
  },
];
const MODEL_PLAN = {
  subgoalId: "round-1",
  action: { kind: "pointer", x: 360, y: 720, button: "left", durationMs: 80 },
  reason: "Select the visibly matching signal",
  complete: false,
} as const;

function reading(overrides: Partial<SceneReading> = {}): SceneReading {
  return {
    sceneId: "signal-sort",
    binding: "signal-sort-browser",
    frameId: "frame-1",
    capturedAtMs: 1000,
    ready: true,
    confidence: .96,
    player: null,
    tick: 0,
    coins: 0,
    hasKey: null,
    controls: {
      "select-blue": { x: 360, y: 720 },
      "select-red": { x: 720, y: 720 },
      submit: { x: 1080, y: 720 },
    },
    fixture: null,
    anomalies: [],
    round: 1,
    signal: "blue",
    selected: null,
    resolved: false,
    ...overrides,
  };
}

function frame(overrides: Partial<VisualFrame> = {}): VisualFrame {
  return {
    id: "frame-1",
    binding: "signal-sort-browser",
    capturedAtMs: 1000,
    width: 1440,
    height: 1050,
    sha256: "a".repeat(64),
    png: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
    ...overrides,
  };
}

function memoryRecord(index: number): MemoryRecord {
  return {
    id: `memory-${index}`,
    kind: "frame",
    atMs: index,
    frameId: `frame-${index}`,
    summary: `Visible frame ${index}`,
    data: { visible: true },
  };
}

function audit(elapsedMs: number, promptTokens: number | null, completionTokens: number | null): ModelCallAudit {
  return {
    requestId: `request-${elapsedMs}`,
    requestedModel: "vision-test",
    responseModel: "vision-test",
    elapsedMs,
    status: "success",
    errorCode: null,
    finishReason: "stop",
    usage: { promptTokens, completionTokens },
  };
}

function fakeProvider(
  output: unknown,
  audits: ModelCallAudit[] = [],
  mode: "local-model" | "remote-model" = "remote-model",
): StructuredProvider & { calls: number; requests: ModelMessage[][] } {
  let calls = 0;
  const requests: ModelMessage[][] = [];
  const pendingAudits = [...audits];
  return {
    provider: { mode, model: "vision-test" },
    get calls() { return calls; },
    requests,
    async structured<T>(
      _schema: ZodType<T>,
      _jsonSchema: unknown,
      messages: ModelMessage[],
      _signal?: AbortSignal,
      onAudit?: (event: ModelCallAudit) => void | Promise<void>,
    ): Promise<T> {
      calls += 1;
      requests.push(messages);
      const event = pendingAudits.shift();
      if (event) await onAudit?.(event);
      return output as T;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("VlmPlanner raw PNG contract", () => {
  test("sends the current PNG with bounded visible context and no answer metadata", async () => {
    const provider = fakeProvider(MODEL_PLAN);
    const recent = vi.fn((_kind?: MemoryRecord["kind"], limit?: number) =>
      Array.from({ length: limit ?? 0 }, (_, index) => memoryRecord(index + 1)));
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });

    await expect(planner.plan(reading(), { recent }, undefined, frame())).resolves.toEqual(MODEL_PLAN);

    expect(recent).toHaveBeenCalledWith(undefined, 8);
    const request = provider.requests[0]!;
    expect(request[0]?.role).toBe("system");
    expect(String(request[0]?.content)).toMatch(/screen-only|untrustricted|untrusted/i);
    expect(request[1]?.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text" }),
      expect.objectContaining({
        type: "image_url",
        image_url: { url: `data:image/png;base64,${Buffer.from(frame().png).toString("base64")}` },
      }),
    ]));
    const text = request[1]!.content as Array<{ type: string; text?: string }>;
    const payload = JSON.parse(text.find(part => part.type === "text")!.text!) as Record<string, unknown>;
    expect(payload).toMatchObject({
      profileId: "signal-sort",
      task: TASK,
      subgoals: SUBGOALS,
      reading: { frameId: "frame-1", signal: "blue", coins: 0 },
      legalActions: { controls: reading().controls },
    });
    expect(payload.recentVisualMemory).toHaveLength(8);
    const prompt = JSON.stringify(request);
    for (const forbidden of ['"seed"', '"fixture"', '"layoutSha256"', '"layout"']) {
      expect(prompt).not.toContain(forbidden);
    }
  });

  test("redacts forbidden answer keys even when memory contains them", async () => {
    const provider = fakeProvider(MODEL_PLAN);
    const record: MemoryRecord = {
      ...memoryRecord(1),
      data: { seed: 7, fixture: "duplicate-submit", layoutSha256: "b".repeat(64), visible: true },
    };
    await new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS })
      .plan(reading(), { recent: () => [record] }, undefined, frame());
    const prompt = JSON.stringify(provider.requests[0]);
    expect(prompt).not.toContain('"seed"');
    expect(prompt).not.toContain('"fixture"');
    expect(prompt).not.toContain('"layoutSha256"');
    const text = provider.requests[0]![1]!.content as Array<{ type: string; text?: string }>;
    const payload = JSON.parse(text.find(part => part.type === "text")!.text!) as {
      recentVisualMemory: Array<{ data: Record<string, unknown> }>;
    };
    expect(payload.recentVisualMemory[0]?.data.visible).toBe(true);
  });

  test("rejects a missing or empty PNG before calling the provider", async () => {
    const provider = fakeProvider(MODEL_PLAN);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await expect(planner.plan(reading(), { recent: () => [] }, undefined, frame({ png: new Uint8Array() })))
      .rejects.toThrow("VISUAL_FRAME_PNG_REQUIRED");
    await expect(planner.plan(reading(), { recent: () => [] })).rejects.toThrow("VISUAL_FRAME_PNG_REQUIRED");
    expect(provider.calls).toBe(0);
    expect(planner.usage.calls).toBe(0);
  });

  test("rejects a frame that does not match the current reading", async () => {
    const provider = fakeProvider(MODEL_PLAN);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await expect(planner.plan(reading(), { recent: () => [] }, undefined, frame({ id: "frame-2" })))
      .rejects.toThrow("VISUAL_FRAME_READING_MISMATCH");
    expect(provider.calls).toBe(0);
  });

  test("rejects schema-invalid actions without a rule fallback", async () => {
    const provider = fakeProvider({
      ...MODEL_PLAN,
      action: { kind: "pointer", x: -1, y: 720, button: "left", durationMs: 80 },
    });
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await expect(planner.plan(reading(), { recent: () => [] }, undefined, frame())).rejects.toThrow();
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 0, failures: 1 });
  });

  test("propagates provider failure and records it without fallback", async () => {
    const provider: StructuredProvider = {
      async structured<T>(): Promise<T> { throw new Error("MODEL_PROVIDER_UNAVAILABLE"); },
    };
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await expect(planner.plan(reading(), { recent: () => [] }, undefined, frame()))
      .rejects.toThrow("MODEL_PROVIDER_UNAVAILABLE");
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 0, failures: 1 });
  });

  test("does not call the provider when already aborted", async () => {
    const provider = fakeProvider(MODEL_PLAN);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    const controller = new AbortController();
    controller.abort();
    await expect(planner.plan(reading(), { recent: () => [] }, controller.signal, frame()))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(provider.calls).toBe(0);
  });

  test("aborts an in-flight provider call that ignores cancellation", async () => {
    let started!: () => void;
    const didStart = new Promise<void>(resolve => { started = resolve; });
    const provider: StructuredProvider = {
      async structured<T>(): Promise<T> {
        started();
        return new Promise<T>(() => {});
      },
    };
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS, maxLatencyMs: 1000 });
    const controller = new AbortController();
    const pending = planner.plan(reading(), { recent: () => [] }, controller.signal, frame());
    await didStart;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(planner.accounting).toMatchObject({ calls: 1, failures: 1, aborts: 1 });
  });

  test("enforces the model latency budget", async () => {
    vi.useFakeTimers();
    const provider: StructuredProvider = {
      async structured<T>(): Promise<T> { return new Promise<T>(() => {}); },
    };
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS, maxLatencyMs: 10 });
    const pending = planner.plan(reading(), { recent: () => [] }, undefined, frame());
    const rejection = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(11);
    await rejection;
    expect(planner.accounting).toMatchObject({ calls: 1, failures: 1, timeouts: 1 });
  });

  test("bounds the rate of emitted model actions", async () => {
    vi.useFakeTimers();
    const provider = fakeProvider(MODEL_PLAN);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS, maxActionsPerSecond: 4 });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    let settled = false;
    const second = planner.plan(reading(), { recent: () => [] }, undefined, frame()).then(plan => {
      settled = true;
      return plan;
    });
    await vi.advanceTimersByTimeAsync(249);
    expect(settled).toBe(false);
    expect(provider.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toEqual(MODEL_PLAN);
    expect(provider.calls).toBe(2);
  });
});

describe("VlmPlanner usage and cost", () => {
  test("aggregates exact token totals, nearest-rank P95, and forwards audits", async () => {
    vi.useFakeTimers();
    const audits = [audit(10, 100, 20), audit(20, 200, 30), audit(30, 300, 40)];
    const provider = fakeProvider(MODEL_PLAN, audits);
    const forwarded: ModelCallAudit[] = [];
    const planner = new VlmPlanner(provider, {
      task: TASK, subgoals: SUBGOALS, maxActionsPerSecond: 20,
      onAudit: event => { forwarded.push(event); },
    });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    const second = planner.plan(reading(), { recent: () => [] }, undefined, frame());
    await vi.advanceTimersByTimeAsync(50);
    await second;
    const third = planner.plan(reading(), { recent: () => [] }, undefined, frame());
    await vi.advanceTimersByTimeAsync(50);
    await third;

    expect(forwarded).toEqual(audits);
    expect(planner.usage).toEqual({
      calls: 3,
      successes: 3,
      failures: 0,
      timeouts: 0,
      aborts: 0,
      promptTokens: 600,
      completionTokens: 90,
      totalTokens: 690,
      planningLatencyP95Ms: 30,
      estimatedUsd: null,
      costReason: "MODEL_PRICING_NOT_CONFIGURED",
    });
    expect(ModelUsageSummarySchema.parse(planner.usage)).toEqual(planner.usage);
  });

  test("keeps token totals null when any provider usage is unknown", async () => {
    const provider = fakeProvider(MODEL_PLAN, [audit(10, 100, null)]);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    expect(planner.usage).toMatchObject({
      promptTokens: null, completionTokens: null, totalTokens: null,
    });
  });

  test("does not invent a zero cost for an unpriced loopback provider", async () => {
    const provider = fakeProvider(MODEL_PLAN, [audit(10, 100, 20)], "local-model");
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    expect(planner.usage).toMatchObject({ estimatedUsd: null, costReason: "LOCAL_HARDWARE_NOT_METERED" });
  });

  test("calculates a nonzero estimate from configured vision prices", async () => {
    vi.stubEnv("PLAYRANGER_VISION_INPUT_USD_PER_MTOK", "2");
    vi.stubEnv("PLAYRANGER_VISION_OUTPUT_USD_PER_MTOK", "4");
    const provider = fakeProvider(MODEL_PLAN, [audit(10, 120, 30)]);
    const planner = new VlmPlanner(provider, { task: TASK, subgoals: SUBGOALS });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    expect(planner.usage).toMatchObject({ costReason: "PRICED" });
    expect(planner.usage.estimatedUsd).toBeCloseTo(.00036, 10);
  });

  test("receives real transport usage through the model client audit callback", async () => {
    const fetchMock = vi.fn(async (_url: unknown, options: RequestInit) => {
      const body = JSON.parse(options.body as string) as { messages: ModelMessage[] };
      expect(body.messages[1]?.content).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "image_url" }),
      ]));
      return Response.json({
        model: "vision-test",
        usage: { prompt_tokens: 8, completion_tokens: 6 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(MODEL_PLAN) } }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new LocalModelClient({ baseUrl: "http://127.0.0.1:30000/v1", model: "vision-test" });
    const planner = new VlmPlanner(client, { task: TASK, subgoals: SUBGOALS });
    await planner.plan(reading(), { recent: () => [] }, undefined, frame());
    expect(planner.usage).toMatchObject({
      calls: 1, successes: 1, promptTokens: 8, completionTokens: 6, totalTokens: 14,
      costReason: "LOCAL_HARDWARE_NOT_METERED",
    });
  });
});
