import { describe, expect, test } from "vitest";
import { GameStateSchema, type Command } from "../packages/protocol/src/index.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { replay } from "../packages/runner/src/replay.ts";
import { gameRules, games } from "../packages/runner/src/games.ts";

describe("游戏注册表（B 方案：规则接口 + 第二实现）", () => {
  test("两个实现共用状态契约但地图不同", () => {
    const grid = gameRules("grid-fixture").createInitialState("duplicate-reward");
    const maze = gameRules("grid-maze").createInitialState("duplicate-reward");
    expect(GameStateSchema.parse(grid)).toBeTruthy();
    expect(GameStateSchema.parse(maze)).toBeTruthy();
    expect(maze.player).not.toEqual(grid.player);
    expect(maze.chests[0]!.position).not.toEqual(grid.chests[0]!.position);
    expect(maze.walls.length).toBeGreaterThan(0);
    expect(Object.keys(games).sort()).toEqual(["grid-fixture", "grid-maze"]);
  });

  test("未知游戏被拒绝，而不是静默回落到默认地图", () => {
    expect(() => gameRules("nope")).toThrow("UNKNOWN_GAME");
  });

  test("网格四边是硬边界：贴边那一步走得到，越界那一步被 blocked", () => {
    const rules = gameRules("grid-fixture");
    const session = new GameSession(rules.createInitialState("normal"), undefined, rules);
    let actionId = 0;
    const step = (command: Command) => {
      const transition = session.act({
        actionId: `edge-${actionId++}`, command, targetId: null, durationTicks: 1,
        expectedStateId: session.observe().stateId,
      });
      return { after: session.inspect(), events: transition.events.map(event => event.type) };
    };
    const walk = (command: Command, times: number) =>
      Array.from({ length: times }, () => step(command));

    // 起点 (1,3)，y=3 这一行没有墙：第 7 步正好踩到 x=8，第 8 步撞右墙。
    const east = walk("move_east", 8);
    expect(east.slice(0, 7).every(result => result.events.includes("moved"))).toBe(true);
    expect(east[6]!.after.player).toEqual({ x: 8, y: 3 });
    expect(east[7]!.events).toEqual(["blocked"]);
    expect(east[7]!.after.player).toEqual({ x: 8, y: 3 });

    // 折返：第 8 步到 x=0，第 9 步撞左墙。
    const west = walk("move_west", 9);
    expect(west[7]!.after.player).toEqual({ x: 0, y: 3 });
    expect(west[8]!.events).toEqual(["blocked"]);
    expect(west[8]!.after.player).toEqual({ x: 0, y: 3 });

    // x=0 整列无墙：向南 3 步到 y=6，再向北 6 步到 y=0，越界均被拦。
    const south = walk("move_south", 4);
    expect(south[2]!.after.player).toEqual({ x: 0, y: 6 });
    expect(south[3]!.events).toEqual(["blocked"]);
    const north = walk("move_north", 7);
    expect(north[5]!.after.player).toEqual({ x: 0, y: 0 });
    expect(north[6]!.events).toEqual(["blocked"]);
  });

  test("第二个实现能跑完整 episode 并被同构建回放复现", async () => {
    const rules = gameRules("grid-maze");
    const session = new GameSession(rules.createInitialState("duplicate-reward"), undefined, rules);
    expect(session.observe().chests[0]!.position).toEqual({ x: 7, y: 3 });
    const result = await runEpisode(session, new BaselinePlanner());
    expect(result.status).toBe("DEFECT_CONFIRMED");
    expect(result.steps.length).toBeGreaterThan(0);
    expect(result.steps.flatMap(step => step.assertions).some(check => !check.passed)).toBe(true);
    expect(replay(result).reproduced).toBe(true);
  });
});
