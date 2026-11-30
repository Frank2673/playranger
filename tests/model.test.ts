import { describe, expect, test } from "vitest";
import { ActionSchema } from "../packages/protocol/src/index.ts";
import { createInitialState, observe } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { envelope, verifyTransition } from "../packages/runner/src/oracle.ts";

describe("协议与回合模型", () => {
  test("拒绝任意代码、额外字段和多逻辑步", () => {
    expect(() => ActionSchema.parse({ command: "eval", code: "1" })).toThrow();
    expect(() => ActionSchema.parse({ ...envelope({ command: "wait", targetId: null }, "e:0", 1), durationTicks: 50 })).toThrow();
    expect(() => ActionSchema.parse({ ...envelope({ command: "wait", targetId: null }, "e:0", 1), shell: "echo" })).toThrow();
  });
  test("观察不推进状态，并且返回值不可改变内部状态", () => {
    const game = new GameSession(createInitialState());
    const first = game.observe();
    first.player.x = 8;
    expect(game.observe().player.x).toBe(1);
    expect(game.observe().tick).toBe(0);
  });
  test("相同动作 ID 幂等，不同内容冲突被拒绝", () => {
    const game = new GameSession(createInitialState());
    const action = envelope({ command: "move_east", targetId: null }, game.observe().stateId, 1);
    const first = game.act(action);
    expect(game.act(action)).toEqual(first);
    expect(game.observe().tick).toBe(1);
    expect(() => game.act({ ...action, command: "move_west" })).toThrow("ACTION_ID_CONFLICT");
  });
  test("过期状态拒绝且不推进逻辑步", () => {
    const game = new GameSession(createInitialState());
    const transition = game.act(envelope({ command: "wait", targetId: null }, "stale:2", 1));
    expect(transition.accepted).toBe(false);
    expect(transition.reason).toBe("STALE_STATE");
    expect(game.observe().tick).toBe(0);
  });
  test("不同 ID 的重复交互触发缺陷，同一冻结规则区分正常版", () => {
    for (const scenario of ["normal", "duplicate-reward"] as const) {
      const initial = createInitialState(scenario);
      initial.player = { x: 3, y: 3 };
      const game = new GameSession(initial);
      for (let i = 1; i <= 2; i++) {
        const before = game.inspect();
        const transition = game.act(envelope({ command: "interact", targetId: "chest-a" }, game.observe().stateId, i));
        const checks = verifyTransition(before, transition, game.inspect());
        expect(checks[0]!.passed).toBe(i === 1 || scenario === "normal");
      }
      expect(game.observe().coins).toBe(scenario === "normal" ? 10 : 20);
    }
  });
  test("完整快照恢复包括动作去重状态，且随机种子明确不适用", () => {
    const game = new GameSession(createInitialState());
    const action = envelope({ command: "move_east", targetId: null }, game.observe().stateId, 1);
    game.act(action);
    const snapshot = game.checkpoint();
    game.act(envelope({ command: "move_east", targetId: null }, game.observe().stateId, 2));
    game.restore(snapshot);
    game.act(action);
    expect(game.observe()).toEqual(observe(snapshot.state));
    expect(snapshot.rng).toEqual({ kind: "not_applicable", seed: null });
  });
  test("不可达交互不能改变金币", () => {
    const game = new GameSession(createInitialState());
    const transition = game.act(envelope({ command: "interact", targetId: "chest-b" }, game.observe().stateId, 1));
    expect(transition.accepted).toBe(false);
    expect(game.observe().coins).toBe(0);
  });
  test("损坏快照的重复回执和无效事件被拒绝", () => {
    const game = new GameSession(createInitialState());
    game.act(envelope({ command: "wait", targetId: null }, game.observe().stateId, 1));
    const snapshot = game.checkpoint();
    snapshot.receipts.push(snapshot.receipts[0]!);
    expect(() => game.restore(snapshot)).toThrow("INVALID_RECEIPT");
    const bad = structuredClone(game.checkpoint()) as unknown as { receipts: { transition: { events: unknown[] } }[] };
    bad.receipts[0]!.transition.events = [{ type: "execute-shell" }];
    expect(() => game.restore(bad)).toThrow();
  });
});
