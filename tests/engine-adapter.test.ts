import { afterEach, describe, expect, test } from "vitest";
import {
  SnapshotSchema,
  type Action, type Observation, type Snapshot, type Transition,
} from "../packages/protocol/src/index.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { gameRules } from "../packages/runner/src/games.ts";
import { SessionService } from "../packages/runner/src/session-service.ts";
import {
  EngineAdapterDescriptorSchema,
  getEngineAdapter,
  groundingAvailability,
  listEngineAdapters,
  registerEngineAdapter,
  resetEngineAdapters,
  type EngineAdapter, type EngineAdapterStatus,
} from "../packages/runner/src/engine-adapter.ts";

/**
 * 进程内最小 test-fixture：只验证 EngineAdapter 接入契约自洽，
 * 它是夹具（test-fixture），不是引擎接入，也不是第二游戏品类。
 */
interface SyncTestFixture extends EngineAdapter {
  observe(): Observation;
  act(action: Action): Transition;
  checkpoint(): Snapshot;
  restore(snapshot: Snapshot): void;
}

function makeFixtureAdapter(id: string, status: EngineAdapterStatus = "skeleton"): SyncTestFixture {
  const rules = gameRules("grid-fixture");
  const session = new GameSession(rules.createInitialState("normal"), undefined, rules);
  const descriptor = EngineAdapterDescriptorSchema.parse({
    id,
    engine: "in-process-test-fixture",
    platform: "webgl",
    grounding: { nameLevel: true, screenLevel: false, engineLevel: false },
    truthSource: "进程内夹具：不依赖引擎真值口径，仅验证接入契约自洽（非引擎接入）",
    status,
  });
  return {
    descriptor,
    observe: () => session.observe(),
    act: action => session.act(action),
    checkpoint: () => session.checkpoint(),
    restore: snapshot => session.restore(snapshot),
  };
}

describe("引擎适配层机制验证骨架（非品类、非真实引擎接入）", () => {
  afterEach(() => resetEngineAdapters());

  test("① 注册表默认空，不预置任何引擎实现", () => {
    expect(listEngineAdapters()).toEqual([]);
  });

  test("② 注册 skeleton descriptor 后 capabilities 里 status=skeleton 而非 available", async () => {
    const adapter = makeFixtureAdapter("caps-skeleton", "skeleton");
    registerEngineAdapter(adapter);
    expect(getEngineAdapter("caps-skeleton")).toBe(adapter);

    const service = new SessionService(".", ".");
    const caps = service.capabilities();
    const entry = caps.engineAdapters.find(item => item.id === "caps-skeleton");
    expect(entry).toEqual({ id: "caps-skeleton", engine: "in-process-test-fixture", status: "skeleton" });
    expect(caps.engineAdapters.some(item => item.status === "available")).toBe(false);
    expect(caps.secondGameCategory).toBe("not-implemented");
    await service.close();
  });

  test("③ skeleton 的 groundingAvailability 对已声明 level 一律 blocked（不授予）", () => {
    const descriptor = EngineAdapterDescriptorSchema.parse({
      id: "ground-skeleton", engine: "test-engine", platform: "windows",
      grounding: { nameLevel: true, screenLevel: true, engineLevel: true },
      truthSource: "声明了真值口径来源，但 status 仍是 skeleton",
      status: "skeleton",
    });
    const result = groundingAvailability(descriptor);
    expect(result.granted).toEqual({ nameLevel: false, screenLevel: false, engineLevel: false });
    expect([...result.blocked].sort()).toEqual(["engineLevel", "nameLevel", "screenLevel"]);
  });

  test("④ 仅 status=available 且 truthSource 非空才授予对应 level", () => {
    const descriptor = EngineAdapterDescriptorSchema.parse({
      id: "ground-available", engine: "test-engine", platform: "webgl",
      grounding: { nameLevel: true, screenLevel: true, engineLevel: false },
      truthSource: "测试用真值口径来源占位",
      status: "available",
    });
    const result = groundingAvailability(descriptor);
    expect(result.granted).toEqual({ nameLevel: true, screenLevel: true, engineLevel: false });
    expect(result.blocked).toEqual([]);
  });

  test("⑤ descriptor 缺 truthSource 被 zod 拒", () => {
    expect(() => EngineAdapterDescriptorSchema.parse({
      id: "no-truth", engine: "test-engine", platform: "webgl",
      grounding: { nameLevel: true, screenLevel: false, engineLevel: false },
      status: "skeleton",
    })).toThrow();
  });

  test("⑥ 模块不导出 Unity/Unreal/Godot 假实现，注册表中也无此类引擎", async () => {
    const module = await import("../packages/runner/src/engine-adapter.ts");
    const exportedNames = Object.keys(module).map(name => name.toLowerCase());
    for (const token of ["unity", "unreal", "godot"]) {
      expect(exportedNames.some(name => name.includes(token))).toBe(false);
    }
    registerEngineAdapter(makeFixtureAdapter("fixture-only"));
    const engines = listEngineAdapters().map(item => item.engine.toLowerCase());
    for (const token of ["unity", "unreal", "godot"]) {
      expect(engines.some(engine => engine.includes(token))).toBe(false);
    }
  });

  test("⑦ 最小进程内 test-fixture 实现 EngineAdapter，接口自洽（非引擎接入）", () => {
    const adapter = makeFixtureAdapter("selfcheck-fixture");
    const before = adapter.observe();
    const snapshot = adapter.checkpoint();
    expect(SnapshotSchema.parse(snapshot)).toBeTruthy();
    adapter.restore(snapshot);
    expect(adapter.observe()).toEqual(before);

    const transition = adapter.act({
      actionId: "selfcheck-1", command: "wait", targetId: null, durationTicks: 1,
      expectedStateId: before.stateId,
    });
    expect(transition.accepted).toBe(true);
  });
});
