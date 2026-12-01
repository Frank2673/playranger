import { describe, expect, test, vi } from "vitest";
import type { ZodType } from "zod";
import {
  SubgoalSchema,
  type SceneReading,
  type Subgoal,
  type VisualAction,
} from "../packages/protocol/src/index.ts";
import {
  GridLabRulePlanner,
  HierarchicalPlanner,
  decomposeTask,
  type VisualMemoryLike,
  type VisualPlan,
  type VisualPlanner,
} from "../packages/runner/src/visual-agent/planner.ts";
import {
  ModelPlanner,
  createVlaActionStream,
  type StructuredProvider,
} from "../packages/runner/src/visual-agent/model-policy.ts";
import type { ModelMessage } from "../packages/runner/src/model-client.ts";
import { authorizeGridLabAction } from "../packages/runner/src/visual-agent/grid-lab-profile.ts";

const TASK = "拿到钥匙并验证宝箱只发一次奖励";
const memory: VisualMemoryLike = { recent: () => [] };
const keyAction = (key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight"): VisualAction =>
  ({ kind: "key", key, durationMs: 120 });

function reading(overrides: Partial<SceneReading> = {}): SceneReading {
  return {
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
    fixture: "normal",
    anomalies: [],
    ...overrides,
  };
}

function failedPlan(subgoalId: string): VisualPlan {
  return { subgoalId, action: keyAction("ArrowRight"), reason: "VISUAL_NO_PROGRESS", complete: false };
}

describe("visual task decomposition", () => {
  test("decomposes only the approved task into cued child subgoals", () => {
    const goals = decomposeTask(`  ${TASK}  `);
    expect(goals.map(goal => goal.id)).toEqual(["root", "acquire-key", "reach-chest", "interact-once", "verify-no-repeat"]);
    expect(goals.map(goal => goal.parentId)).toEqual([null, "root", "root", "root", "root"]);
    expect(goals.every(goal => SubgoalSchema.safeParse(goal).success)).toBe(true);
    expect(goals[0]).toMatchObject({ status: "pending", attempts: 0, maxAttempts: 3, expected: [] });
    expect(goals[1]?.expected).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "key-visible", region: "hud.key", predicate: "boolean_true", expected: true }),
      expect.objectContaining({ id: "key-location", region: "board.player", predicate: "object_at", expected: { x: 6, y: 2 } }),
    ]));
    expect(goals[2]?.expected).toContainEqual(expect.objectContaining({
      id: "chest-location", region: "board.player", predicate: "object_at", expected: { x: 6, y: 3 },
    }));
    expect(goals[3]?.expected).toContainEqual(expect.objectContaining({
      id: "first-reward-observed", region: "hud.coins", predicate: "changed", expected: true,
    }));
    expect(goals[4]?.expected).toContainEqual(expect.objectContaining({
      id: "second-reward-unchanged", region: "hud.coins", predicate: "changed", expected: false,
    }));
  });

  test("rejects unapproved task text instead of inventing a plan", () => {
    expect(() => decomposeTask("打开宝箱")).toThrow("UNKNOWN_TASK");
  });
});

describe("GridLabRulePlanner", () => {
  test("moves to the calibrated key and chest, interacts twice, then verifies no repeat", async () => {
    const planner = new GridLabRulePlanner();
    const route: Array<[SceneReading, VisualAction | null, boolean]> = [
      [reading(), keyAction("ArrowRight"), false],
      [reading({ player: { x: 2, y: 3 }, tick: 1 }), keyAction("ArrowRight"), false],
      [reading({ player: { x: 3, y: 3 }, tick: 2 }), keyAction("ArrowRight"), false],
      [reading({ player: { x: 4, y: 3 }, tick: 3 }), keyAction("ArrowRight"), false],
      [reading({ player: { x: 5, y: 3 }, tick: 4 }), keyAction("ArrowRight"), false],
      [reading({ player: { x: 6, y: 3 }, tick: 5 }), keyAction("ArrowUp"), false],
      [reading({ player: { x: 6, y: 2 }, tick: 6 }), null, false],
      [reading({ player: { x: 6, y: 2 }, tick: 6, hasKey: true }), keyAction("ArrowDown"), false],
      [reading({ player: { x: 6, y: 3 }, tick: 7, hasKey: true }), {
        kind: "pointer", x: 800, y: 700, button: "left", durationMs: 80,
      }, false],
      [reading({ player: { x: 6, y: 3 }, tick: 8, hasKey: true, coins: 15 }), {
        kind: "pointer", x: 800, y: 700, button: "left", durationMs: 80,
      }, false],
      [reading({ player: { x: 6, y: 3 }, tick: 9, hasKey: true, coins: 15 }), null, true],
    ];

    const subgoalIds: string[] = [];
    for (const [scene, action, complete] of route) {
      const plan = await planner.plan(scene, memory);
      expect(plan.action).toEqual(action);
      expect(plan.complete).toBe(complete);
      subgoalIds.push(plan.subgoalId);
      if (plan.action?.kind === "key") expect(plan.action.durationMs).toBeLessThanOrEqual(250);
    }
    expect(subgoalIds).toEqual([
      "acquire-key", "acquire-key", "acquire-key", "acquire-key", "acquire-key", "acquire-key",
      "acquire-key", "reach-chest", "interact-once", "verify-no-repeat", "verify-no-repeat",
    ]);
  });

  test("routes to a visible dynamic key around a wall with BFS", async () => {
    const planner = new GridLabRulePlanner();
    const scene = reading({
      player: { x: 2, y: 1 },
      landmarks: { key: { x: 5, y: 4 }, chest: { x: 7, y: 5 }, exit: { x: 1, y: 5 } },
      walls: [{ x: 3, y: 1 }, { x: 3, y: 2 }],
      fixture: null,
    });
    const first = await planner.plan(scene, memory);
    expect(first.action).toEqual(keyAction("ArrowDown"));
    const second = await planner.plan({ ...scene, player: { x: 2, y: 2 } }, memory);
    expect(second.action).toEqual(keyAction("ArrowDown"));
    const third = await planner.plan({ ...scene, player: { x: 2, y: 3 } }, memory);
    expect(third.action).toEqual(keyAction("ArrowRight"));
  });

  test("routes to the visible chest after the acquired key disappears", async () => {
    const planner = new GridLabRulePlanner();
    const scene = reading({
      player: { x: 5, y: 4 },
      hasKey: true,
      landmarks: { key: null, chest: { x: 7, y: 4 }, exit: { x: 1, y: 1 } },
      fixture: null,
    });
    const plan = await planner.plan(scene, memory);
    expect(plan.subgoalId).toBe("reach-chest");
    expect(plan.action).toEqual(keyAction("ArrowRight"));
  });

  test("authorizes interaction beside the visible chest instead of calibrated coordinates", () => {
    const action = { kind: "pointer", x: 800, y: 700, button: "left", durationMs: 80 } as const;
    const scene = reading({ player: { x: 7, y: 5 }, landmarks: { key: { x: 2, y: 2 }, chest: { x: 7, y: 4 }, exit: { x: 8, y: 8 } } });
    expect(authorizeGridLabAction(action, scene).action).toEqual(action);
    expect(() => authorizeGridLabAction(action, { ...scene, player: { x: 6, y: 3 } })).toThrow("INTERACT_TARGET_NOT_ADJACENT");
    expect(() => authorizeGridLabAction(action, { ...scene, landmarks: { key: null, chest: null, exit: null } })).toThrow("INTERACT_TARGET_NOT_ADJACENT");
  });

  test("does not substitute calibrated landmarks for missing visual evidence", async () => {
    const planner = new GridLabRulePlanner();
    for (const landmarks of [undefined, { key: null, chest: null, exit: null }]) {
      const plan = await planner.plan(reading({ fixture: null, landmarks }), memory);
      expect(plan.action).toBeNull();
      expect(plan.reason).toMatch(/landmark|地标/i);
    }
  });

  test("does not invent movement when the player anchor is unknown", async () => {
    const plan = await new GridLabRulePlanner().plan(reading({ player: null }), memory);
    expect(plan).toMatchObject({ subgoalId: "acquire-key", action: null, complete: false });
    expect(plan.reason).toMatch(/player|玩家/);
  });

  test("stops safely on a blocked route without dispatching input", async () => {
    const plan = await new GridLabRulePlanner().plan(reading({ fixture: "blocked-route" }), memory);
    expect(plan).toMatchObject({ action: null, complete: false });
    expect(plan.reason).toMatch(/blocked|受阻/i);
  });

  test("reports a repeated reward as visual failure rather than success", async () => {
    const planner = new GridLabRulePlanner();
    await planner.plan(reading({ player: { x: 6, y: 3 }, tick: 0, hasKey: true }), memory);
    await planner.plan(reading({ player: { x: 6, y: 3 }, tick: 1, hasKey: true, coins: 15 }), memory);
    const plan = await planner.plan(reading({ player: { x: 6, y: 3 }, tick: 2, hasKey: true, coins: 30 }), memory);
    expect(plan).toMatchObject({ subgoalId: "verify-no-repeat", action: null, complete: false });
    expect(plan.reason).toMatch(/repeat|重复/i);
  });
});

describe("HierarchicalPlanner", () => {
  test("tracks attempts and delegates replanning after repeated visual failure", async () => {
    const replacement: Subgoal = {
      id: "recover-route", description: "重新观察路线", expected: [], status: "pending",
      attempts: 0, maxAttempts: 3, parentId: "root",
    };
    let current = "acquire-key";
    let replans = 0;
    const delegate: VisualPlanner = {
      async plan(): Promise<VisualPlan> {
        return current === replacement.id
          ? { subgoalId: current, action: null, reason: "VISUAL_ROUTE_RECOVERED", complete: true }
          : failedPlan(current);
      },
      replan(goal): Subgoal[] {
        replans += 1;
        expect(goal.id).toBe("acquire-key");
        current = replacement.id;
        return [replacement];
      },
    };
    const planner = new HierarchicalPlanner(delegate, { maxFailures: 2 });
    expect((await planner.plan(reading(), memory)).complete).toBe(false);
    expect(planner.currentSubgoal.id).toBe("acquire-key");
    expect(planner.attempts).toBe(1);
    const replanned = await planner.plan(reading(), memory);
    expect(replanned).toMatchObject({ subgoalId: "recover-route", action: null, complete: false });
    expect(replanned.reason).toMatch(/replan|重规划/i);
    expect(replans).toBe(1);
    expect(planner.attempts).toBe(0);
    expect((await planner.plan(reading(), memory)).complete).toBe(true);
  });

  test("keeps the verification subgoal across a transient unreadable frame", async () => {
    const planner = new HierarchicalPlanner(new GridLabRulePlanner());
    await planner.plan(reading({ player: { x: 6, y: 3 }, tick: 0, hasKey: true }), memory);
    await planner.plan(reading({ player: { x: 6, y: 3 }, tick: 1, hasKey: true, coins: 15 }), memory);
    const waiting = await planner.plan(reading({ ready: false, player: null, tick: null, coins: null, hasKey: null }), memory);
    expect(waiting.subgoalId).toBe("verify-no-repeat");
    expect(waiting.reason).toContain("VISUAL_EVIDENCE_NOT_READY");
    expect(waiting.reason).not.toContain("ESCALATION_REQUIRED");
    expect(planner.currentSubgoal.id).toBe("verify-no-repeat");
    expect(planner.attempts).toBe(2);
  });

  test("escalates after the bounded replan budget instead of looping forever", async () => {
    let replans = 0;
    const delegate: VisualPlanner = {
      async plan(): Promise<VisualPlan> { return failedPlan("acquire-key"); },
      replan(goal): Subgoal[] {
        replans += 1;
        return [{ ...goal, id: `recover-${replans}`, status: "pending", attempts: 0 }];
      },
    };
    const planner = new HierarchicalPlanner(delegate, { maxFailures: 2, maxReplans: 1 });
    await planner.plan(reading(), memory);
    await planner.plan(reading(), memory);
    await planner.plan(reading(), memory);
    await planner.plan(reading(), memory);
    const stopped = await planner.plan(reading(), memory);
    expect(replans).toBe(1);
    expect(stopped).toMatchObject({ action: null, complete: false });
    expect(stopped.reason).toMatch(/ESCALAT|escalat|升级/);
  });

  test("escalates honestly when the delegate cannot replan", async () => {
    const planner = new HierarchicalPlanner({
      async plan(): Promise<VisualPlan> { return failedPlan("acquire-key"); },
    }, { maxFailures: 2 });
    await planner.plan(reading(), memory);
    const stopped = await planner.plan(reading(), memory);
    expect(stopped).toMatchObject({ action: null, complete: false });
    expect(stopped.reason).toMatch(/ESCALAT|escalat|升级/i);
  });
});

const modelPlan = {
  subgoalId: "acquire-key",
  action: { kind: "key", key: "ArrowRight", durationMs: 100 },
  reason: "Move toward the visible key",
  complete: false,
};

function fakeProvider(output: unknown | ((signal?: AbortSignal) => Promise<unknown>)): StructuredProvider & { calls: number } {
  let calls = 0;
  return {
    get calls() { return calls; },
    async structured<T>(
      _schema: ZodType<T>,
      _jsonSchema: unknown,
      _messages: ModelMessage[],
      signal?: AbortSignal,
    ): Promise<T> {
      calls += 1;
      return (typeof output === "function" ? await output(signal) : output) as T;
    },
  };
}

describe("ModelPlanner", () => {
  test("accepts a schema-valid structured plan and accounts for the model call", async () => {
    const provider = fakeProvider(modelPlan);
    const planner = new ModelPlanner(provider);
    await expect(planner.plan(reading(), memory)).resolves.toEqual(modelPlan);
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 1, failures: 0, aborts: 0, timeouts: 0 });
  });

  test("rejects invalid model JSON without a baseline fallback", async () => {
    const provider = fakeProvider(() => Promise.resolve(JSON.parse("{not-json")));
    const planner = new ModelPlanner(provider);
    await expect(planner.plan(reading(), memory)).rejects.toBeInstanceOf(SyntaxError);
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 0, failures: 1 });
  });

  test("revalidates model actions and rejects schema-invalid output", async () => {
    const provider = fakeProvider({
      ...modelPlan, action: { kind: "key", key: "F12", durationMs: 100 },
    });
    const planner = new ModelPlanner(provider);
    await expect(planner.plan(reading(), memory)).rejects.toThrow();
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 0, failures: 1 });
  });

  test("passes the caller's task and derived subgoals to the model", async () => {
    const messages: ModelMessage[][] = [];
    const provider: StructuredProvider = {
      async structured<T>(_schema: ZodType<T>, _jsonSchema: unknown, request: ModelMessage[]): Promise<T> {
        messages.push(request);
        return modelPlan as T;
      },
    };
    const task = `  ${TASK}  `;
    await new ModelPlanner(provider, { task }).plan(reading(), memory);
    const payload = JSON.parse(String(messages[0]?.[1]?.content)) as { task: string; subgoals: Subgoal[] };
    expect(payload.task).toBe(task);
    expect(payload.subgoals.map(goal => goal.id)).toEqual(decomposeTask(task).map(goal => goal.id));
  });

  test("fails explicitly when the provider is unavailable", () => {
    expect(() => new ModelPlanner(undefined as unknown as StructuredProvider)).toThrow("MODEL_PROVIDER_UNAVAILABLE");
  });

  test("propagates provider failure instead of returning a rule action", async () => {
    const provider = fakeProvider(() => Promise.reject(new Error("MODEL_PROVIDER_UNAVAILABLE")));
    const planner = new ModelPlanner(provider);
    await expect(planner.plan(reading(), memory)).rejects.toThrow("MODEL_PROVIDER_UNAVAILABLE");
    expect(planner.accounting).toMatchObject({ calls: 1, successes: 0, failures: 1 });
  });

  test("does not call the provider when already aborted", async () => {
    const provider = fakeProvider(modelPlan);
    const controller = new AbortController();
    controller.abort();
    const planner = new ModelPlanner(provider);
    await expect(planner.plan(reading(), memory, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(provider.calls).toBe(0);
    expect(planner.accounting.calls).toBe(0);
  });

  test("enforces maximum model latency even if the provider ignores cancellation", async () => {
    vi.useFakeTimers();
    try {
      const provider = fakeProvider(() => new Promise(() => {}));
      const planner = new ModelPlanner(provider, { maxLatencyMs: 10 });
      const pending = planner.plan(reading(), memory);
      const rejection = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
      await vi.advanceTimersByTimeAsync(11);
      await rejection;
      expect(planner.accounting).toMatchObject({ calls: 1, failures: 1, timeouts: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  test("aborts an in-flight provider call that ignores its signal", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const provider = fakeProvider(() => {
      markStarted();
      return new Promise(() => {});
    });
    const planner = new ModelPlanner(provider, { maxLatencyMs: 1000 });
    const controller = new AbortController();
    const pending = planner.plan(reading(), memory, controller.signal);
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(planner.accounting).toMatchObject({ calls: 1, failures: 1, aborts: 1 });
  });

  test("bounds the rate of emitted model actions", async () => {
    vi.useFakeTimers();
    try {
      const provider = fakeProvider(modelPlan);
      const planner = new ModelPlanner(provider, { maxActionsPerSecond: 4 });
      await planner.plan(reading(), memory);
      let settled = false;
      const second = planner.plan(reading(), memory).then(plan => { settled = true; return plan; });
      await vi.advanceTimersByTimeAsync(249);
      expect(settled).toBe(false);
      expect(provider.calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(second).resolves.toEqual(modelPlan);
      expect(provider.calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("VLA action stream", () => {
  test("validates each chunk and fails explicitly on invalid output", async () => {
    const provider = fakeProvider(() => Promise.resolve(providerOutputs.shift()));
    const providerOutputs: unknown[] = [
      { kind: "key", key: "ArrowRight", durationMs: 100 },
      { kind: "key", key: "F12", durationMs: 100 },
    ];
    const stream = createVlaActionStream(provider, { maxActions: 2 });
    const iterator = stream[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({
      done: false, value: { kind: "key", key: "ArrowRight", durationMs: 100 },
    });
    await expect(iterator.next()).rejects.toThrow();
    expect(stream.accounting).toMatchObject({ calls: 2, successes: 1, failures: 1 });
  });

  test("bounds stream action rate and total chunks", async () => {
    vi.useFakeTimers();
    try {
      const provider = fakeProvider({ kind: "key", key: "ArrowRight", durationMs: 100 });
      const stream = createVlaActionStream(provider, { maxActions: 2, maxActionsPerSecond: 2 });
      const iterator = stream[Symbol.asyncIterator]();
      await iterator.next();
      let settled = false;
      const second = iterator.next().then(result => { settled = true; return result; });
      await vi.advanceTimersByTimeAsync(499);
      expect(settled).toBe(false);
      expect(provider.calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await second;
      await expect(iterator.next()).resolves.toMatchObject({ done: true });
      expect(provider.calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels an in-flight stream provider call", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const provider = fakeProvider(() => {
      markStarted();
      return new Promise(() => {});
    });
    const controller = new AbortController();
    const stream = createVlaActionStream(provider, { signal: controller.signal, maxLatencyMs: 1000 });
    const pending = stream[Symbol.asyncIterator]().next();
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(stream.accounting).toMatchObject({ calls: 1, aborts: 1 });
  });

  test("rejects unavailable providers synchronously", () => {
    expect(() => createVlaActionStream(undefined as unknown as StructuredProvider)).toThrow("MODEL_PROVIDER_UNAVAILABLE");
  });
});
