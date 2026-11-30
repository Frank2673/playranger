import {
  canonical,
  type Action, type AssertionResult, type GameState, type Position, type Transition,
} from "../../protocol/src/index.ts";

/**
 * 跨适配器不变量（2026-11-09 审计日）。
 *
 * 这些断言只看协议层事实（tick / 位置 / 金币 / 钥匙 / 出口 / 事件），
 * 不假设具体关卡布局，因此同一个 runner 可以检查第二个游戏。
 * 历史口径：交互动作的第一条断言必须是宝箱奖励规则（旧门与报告都按 checks[0] 读）。
 */

const DIRECTIONS: Partial<Record<Action["command"], Position>> = {
  move_north: { x: 0, y: -1 },
  move_south: { x: 0, y: 1 },
  move_east: { x: 1, y: 0 },
  move_west: { x: -1, y: 0 },
};

const samePosition = (a: Position, b: Position): boolean => a.x === b.x && a.y === b.y;

function assertion(
  actionId: string, ruleId: string, passed: boolean, expected: number, actual: number, message: string,
): AssertionResult {
  return { ruleId, passed, expected, actual, actionId, message };
}

export function verifyTransition(
  before: GameState, transition: Transition, after: GameState,
): AssertionResult[] {
  const results: AssertionResult[] = [];
  const action = transition.action;
  const id = action.actionId;
  const has = (type: Transition["events"][number]["type"]): boolean =>
    transition.events.some(event => event.type === type);

  if (!transition.accepted) {
    const unchanged = canonical(before) === canonical(after);
    results.push(assertion(id, "transition.rejected.no-mutation", unchanged, 0, unchanged ? 0 : 1,
      "被拒绝的动作不得改变游戏状态"));
    return results;
  }

  if (action.command === "interact") {
    const chest = before.chests.find(item => item.id === action.targetId);
    if (!chest) {
      results.push(assertion(id, "chest.target-known", false, 1, 0,
        `交互目标不在可见宝箱中：${action.targetId ?? "null"}`));
    } else {
      const expected = chest.opened ? 0 : chest.reward;
      const actual = after.coins - before.coins;
      results.push(assertion(id, chest.opened ? "chest.reward.once" : "chest.reward.first",
        expected === actual, expected, actual,
        expected === actual ? "奖励符合规则" : `奖励异常：预期 +${expected}，实际 +${actual}`));
      const openedAfter = after.chests.find(item => item.id === chest.id);
      results.push(assertion(id, "chest.opened-marked", openedAfter?.opened === true,
        1, openedAfter?.opened === true ? 1 : 0, "交互后宝箱必须标记为已开启"));
    }
  }

  results.push(assertion(id, "tick.advances", after.tick === before.tick + 1,
    before.tick + 1, after.tick, `逻辑步必须恰好推进 1：预期 ${before.tick + 1}，实际 ${after.tick}`));
  results.push(assertion(id, "coins.monotonic", after.coins >= before.coins,
    before.coins, after.coins, "金币不得减少"));

  const direction = DIRECTIONS[action.command];
  if (direction) {
    const target = { x: before.player.x + direction.x, y: before.player.y + direction.y };
    if (has("moved")) {
      results.push(assertion(id, "move.position-matches-command", samePosition(after.player, target),
        1, samePosition(after.player, target) ? 1 : 0, "moved 事件必须对应一个方向的位移"));
    } else if (has("blocked")) {
      results.push(assertion(id, "move.blocked-keeps-position", samePosition(after.player, before.player),
        1, samePosition(after.player, before.player) ? 1 : 0, "blocked 事件不得改变位置"));
    } else {
      results.push(assertion(id, "move.event-present", false, 1, 0,
        "移动命令必须产生 moved 或 blocked 事件"));
    }
  } else {
    results.push(assertion(id, "action.position-unchanged", samePosition(after.player, before.player),
      1, samePosition(after.player, before.player) ? 1 : 0, "非移动命令不得改变位置"));
  }

  if (after.hasKey && !before.hasKey) {
    const atKey = samePosition(after.player, before.keyPosition);
    results.push(assertion(id, "key.only-at-key-position", atKey, 1, atKey ? 1 : 0,
      "只能在钥匙位置获得钥匙"));
    results.push(assertion(id, "key.event-present", has("key"), 1, has("key") ? 1 : 0,
      "获得钥匙必须产生 key 事件"));
  }
  if (before.hasKey && !after.hasKey) {
    results.push(assertion(id, "key.never-lost", false, 1, 0, "钥匙不得丢失"));
  }

  if (after.terminated && !before.terminated) {
    // 判定口径是「动作结束时持有钥匙 / 动作结束时站在出口」——踩上去的那一步也要通过。
    results.push(assertion(id, "exit.requires-key", after.hasKey, 1, after.hasKey ? 1 : 0,
      "没有钥匙时不得通关"));
    const atExit = samePosition(after.player, before.exitPosition);
    results.push(assertion(id, "exit.only-at-exit", atExit, 1, atExit ? 1 : 0,
      "只能在出口位置通关"));
    results.push(assertion(id, "exit.event-present", has("exit"), 1, has("exit") ? 1 : 0,
      "通关必须产生 exit 事件"));
  }
  if (before.terminated) {
    results.push(assertion(id, "terminated.is-terminal", false, 1, 0, "已结束的回合不得继续接受动作"));
  }
  return results;
}

export function envelope(
  intent: Pick<Action, "command" | "targetId">, stateId: string, index: number,
): Action {
  return { ...intent, durationTicks: 1, actionId: `action-${index}`, expectedStateId: stateId };
}
