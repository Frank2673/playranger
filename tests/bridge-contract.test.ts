import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  PLAYRANGER_BRIDGE_KEY, readBridge,
  type BridgeHost, type PlayrangerBridge,
} from "../packages/protocol/src/bridge.ts";
import type { Action, Observation } from "../packages/protocol/src/index.ts";

const read = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

function observation(tick: number): Observation {
  const position = { x: 1, y: 1 };
  return {
    episodeId: "episode", stateId: `state-${tick}`, tick,
    player: position, coins: 0, chests: [], hasKey: false,
    keyPosition: position, exitPosition: position, walls: [],
    legalActions: [], outcome: { terminated: false, truncated: false },
  };
}

/** 最小假桥：observe 是活性 getter，act 会推进状态并记下调用。 */
function fakeBridge(): { bridge: PlayrangerBridge; calls: Action[] } {
  let current = observation(1);
  const calls: Action[] = [];
  const bridge: PlayrangerBridge = {
    observe: () => current,
    act: action => {
      calls.push(action);
      current = observation(current.tick + 1);
      return {
        action, accepted: true, reason: null,
        fromStateId: current.stateId, toStateId: current.stateId, events: [],
      };
    },
    // 本测试只验证 observe/act 读取路径，checkpoint/restore 不参与。
    checkpoint: () => { throw new Error("not used in bridge contract test"); },
    restore: () => { throw new Error("not used in bridge contract test"); },
  };
  return { bridge, calls };
}

describe("WebGL 状态桥契约（注入方 / 消费方一致）", () => {
  test("桥名单一事实源：注入方写入的 key == 消费方读取的 key == 共享常量", () => {
    const injector = read("../apps/grid-game/src/main.ts");
    const consumer = read("../packages/runner/src/webgl-adapter.ts");

    expect(PLAYRANGER_BRIDGE_KEY).toBe("playranger");
    // 注入方按窗口 key 写入，并按共享形状声明（形状漂移会编译失败）。
    expect(injector).toContain(`window.${PLAYRANGER_BRIDGE_KEY} =`);
    expect(injector).toContain("satisfies PlayrangerBridge");
    // 消费方读取同一 key，并调用注入方真实存在的 observe()/act() 成员。
    expect(consumer).toContain(`window.${PLAYRANGER_BRIDGE_KEY}`);
    expect(consumer).toMatch(/window\.playranger!\.observe\(\)/);
    expect(consumer).toMatch(/window\.playranger!\.act\(/);
    // 两侧都不得残留旧桥名。
    expect(injector).not.toContain("__playranger");
    expect(consumer).not.toContain("__playranger");
  });

  test("契约形状可用：observe 取当前观测，act 走注入方方法（非过期快照）", () => {
    const { bridge, calls } = fakeBridge();
    const host: BridgeHost = { [PLAYRANGER_BRIDGE_KEY]: bridge };
    const resolved = readBridge(host);

    expect(resolved).toBe(bridge);
    expect(resolved!.observe().tick).toBe(1);

    const action = { command: "wait", targetId: null, durationTicks: 1 } as Action;
    resolved!.act(action);
    expect(calls).toEqual([action]);
    // 再次观察拿到推进后的状态，证明 observe 是活性 getter 而不是注入时的快照。
    expect(resolved!.observe().tick).toBe(2);
  });

  test("缺桥或形状不完整时判为不可用", () => {
    expect(readBridge({})).toBeNull();
    const partial = { observe: () => observation(1) } as unknown as PlayrangerBridge;
    expect(readBridge({ [PLAYRANGER_BRIDGE_KEY]: partial })).toBeNull();
  });

  test("文案与专用钩子：修桥名不留半新半旧，pilot/probe 钩子保持独立", () => {
    for (const relative of [
      "../packages/runner/src/platforms.ts",
      "../packages/runner/src/import-probe.ts",
      "../docs/DESIGN-2026-11-10-playtest-agent-product.md",
    ]) {
      expect(read(relative)).not.toContain("__playranger");
    }
    // 这两个是不同用途的钩子，不能顺手改坏。
    expect(read("../packages/runner/src/pilot-browser.ts")).toContain("__playrangerPilot");
    expect(read("../packages/runner/src/patrol.ts")).toContain("__playrangerProbe");
  });
});
