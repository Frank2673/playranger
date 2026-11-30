import { describe, expect, test } from "vitest";
import {
  type Action, type GameState, type Transition,
} from "../packages/protocol/src/index.ts";
import { createInitialState, stateId } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { envelope, verifyTransition } from "../packages/runner/src/oracle.ts";

/** 构造一个「已接受但可伪造」的 transition，用于检验不变量本身。 */
function forged(
  before: GameState, command: Action["command"], events: Transition["events"],
  mutate: (after: GameState) => void = () => {}, targetId: string | null = null,
): { before: GameState; after: GameState; transition: Transition } {
  const action = envelope({ command, targetId }, stateId(before), 1);
  const after = structuredClone(before);
  after.tick = before.tick + 1;
  mutate(after);
  const transition: Transition = {
    action, accepted: true, reason: null,
    fromStateId: stateId(before), toStateId: stateId(after), events,
  };
  return { before, after, transition };
}

const rule = (results: ReturnType<typeof verifyTransition>, id: string) =>
  results.find(item => item.ruleId === id);

describe("跨适配器不变量（2026-11-09 审计日）", () => {
  test("拒绝的动作不得改变状态，且只产生一条断言", () => {
    const game = new GameSession(createInitialState());
    const before = game.inspect();
    const transition = game.act(envelope({ command: "wait", targetId: null }, "stale:9", 1));
    const results = verifyTransition(before, transition, game.inspect());
    expect(results).toHaveLength(1);
    expect(results[0]!.ruleId).toBe("transition.rejected.no-mutation");
    expect(results[0]!.passed).toBe(true);
  });

  test("伪造 moved 事件但位置未变会被判红", () => {
    const { before, after, transition } = forged(createInitialState(), "move_east", [{ type: "moved" }]);
    const results = verifyTransition(before, transition, after);
    expect(rule(results, "move.position-matches-command")?.passed).toBe(false);
  });

  test("blocked 事件却发生位移会被判红", () => {
    const { before, after, transition } = forged(createInitialState(), "move_east",
      [{ type: "blocked" }], state => { state.player = { x: 2, y: 3 }; });
    const results = verifyTransition(before, transition, after);
    expect(rule(results, "move.blocked-keeps-position")?.passed).toBe(false);
  });

  test("逻辑步未推进会被判红", () => {
    const { before, after, transition } = forged(createInitialState(), "move_east",
      [{ type: "moved" }], state => { state.player = { x: 2, y: 3 }; state.tick = 0; });
    const results = verifyTransition(before, transition, after);
    expect(rule(results, "tick.advances")?.passed).toBe(false);
  });

  test("金币减少会被判红", () => {
    const initial = createInitialState();
    initial.coins = 20;
    const loss = forged(initial, "wait", [{ type: "wait" }], state => { state.coins = 15; });
    expect(rule(verifyTransition(loss.before, loss.transition, loss.after), "coins.monotonic")?.passed)
      .toBe(false);
  });

  test("不在钥匙位置却拿到钥匙会被判红", () => {
    const { before, after, transition } = forged(createInitialState(), "wait",
      [{ type: "key" }], state => { state.hasKey = true; });
    const results = verifyTransition(before, transition, after);
    expect(rule(results, "key.only-at-key-position")?.passed).toBe(false);
    expect(rule(results, "key.event-present")?.passed).toBe(true);
  });

  test("没有钥匙却通关会被判红", () => {
    const initial = createInitialState();
    initial.player = { x: 7, y: 3 };
    const { before, after, transition } = forged(initial, "wait",
      [{ type: "exit" }], state => { state.terminated = true; });
    const results = verifyTransition(before, transition, after);
    expect(rule(results, "exit.requires-key")?.passed).toBe(false);
    expect(rule(results, "exit.only-at-exit")?.passed).toBe(true);
  });

  test("交互未知宝箱会被判红", () => {
    const { before, after, transition } = forged(createInitialState(), "interact",
      [{ type: "noop" }], () => {}, "chest-z");
    expect(rule(verifyTransition(before, transition, after), "chest.target-known")?.passed).toBe(false);
  });

  test("交互奖励规则仍是第一条（报告与旧门按 checks[0] 读）", () => {
    const initial = createInitialState("normal");
    initial.player = { x: 3, y: 3 };
    const game = new GameSession(initial);
    const before = game.inspect();
    const transition = game.act(envelope({ command: "interact", targetId: "chest-a" }, game.observe().stateId, 1));
    const results = verifyTransition(before, transition, game.inspect());
    expect(results[0]!.ruleId).toBe("chest.reward.first");
    expect(results[0]!.passed).toBe(true);
    expect(results.every(item => item.passed)).toBe(true);
  });

  test("真实合法走一步时全部不变量通过", () => {
    const game = new GameSession(createInitialState());
    const before = game.inspect();
    const transition = game.act(envelope({ command: "move_east", targetId: null }, game.observe().stateId, 1));
    const results = verifyTransition(before, transition, game.inspect());
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(item => item.passed)).toBe(true);
    expect(rule(results, "move.position-matches-command")?.passed).toBe(true);
  });
});
