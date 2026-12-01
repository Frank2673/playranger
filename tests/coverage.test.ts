import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  computeCoverage, coverageMarkdown, coverageSummaryLine, CoverageScopeSchema,
  type CoverageInput,
} from "../packages/runner/src/coverage.ts";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

const scope = {
  version: "0.1",
  targetId: "grid-fixture",
  provenance: "测试用手写范围：3×2 网格，无墙体，三个动作，一个宝箱。",
  space: { kind: "grid", width: 3, height: 2, unreachable: [] },
  actionTypes: ["move_east", "wait", "interact"],
  interactables: ["chest-a"],
} as const;

interface Cell { x: number; y: number }
interface ActionSpec { command: string; targetId?: string | null }

let counter = 0;

/** 造一条 case 轨迹：cells[0] 是初始位置，之后每步落在 cells[i+1]。 */
function caseTrace(
  cells: Cell[], actions: ActionSpec[],
  options: { gameId?: string | null; completed?: boolean; scenario?: string } = {},
): CoverageInput {
  counter += 1;
  const scenario = options.scenario ?? "duplicate-reward";
  const state = (cell: Cell, terminated = false) => ({
    scenario, player: cell, coins: 0, hasKey: false, terminated,
    chests: [{ opened: false }, { opened: false }],
  });
  return {
    path: `runs/case-${counter}/result.json`,
    gameId: options.gameId === undefined ? "grid-fixture" : options.gameId,
    data: {
      status: "DEFECT_CONFIRMED",
      initial: { state: state(cells[0]!) },
      steps: actions.map((action, index) => ({
        action: { command: action.command, targetId: action.targetId ?? null },
        before: state(cells[index] ?? cells[index - 1]!),
        after: state(cells[index + 1] ?? cells[index]!, Boolean(options.completed) && index === actions.length - 1),
      })),
    },
  };
}

function reproTrace(
  gameId: string,
  steps: { channel: "grid" | "ui"; type?: string; target?: string; command?: string; stateHash?: string }[],
): CoverageInput {
  counter += 1;
  return {
    path: `runs/repro-${counter}/repro.json`,
    gameId,
    data: {
      target: { game: gameId },
      steps: steps.map(step => ({
        action: step.channel === "ui"
          ? { channel: "ui", action: { type: step.type, ...(step.target ? { target: step.target } : {}) } }
          : { channel: "grid", action: { command: step.command, targetId: null } },
        stateHash: step.stateHash ?? null,
      })),
    },
  };
}

describe("覆盖率账本（C9 前置）", () => {
  test("分母由范围决定，分子是轨迹并集", () => {
    const report = computeCoverage(scope, [
      caseTrace([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
        [{ command: "move_east" }, { command: "move_east" }]),
      caseTrace([{ x: 0, y: 1 }], [{ command: "wait" }]),
    ]);
    expect(report.status).toBe("covered");
    expect(report.space.declared).toBe(6);
    expect(report.space.visited).toBe(4);
    expect(report.space.percent).toBeCloseTo(66.7, 1);
    expect(report.actionTypes).toMatchObject({ declared: 3, visited: 2, missing: ["interact"] });
    expect(report.interactables).toMatchObject({ declared: 1, visited: 0, missing: ["chest-a"] });
    expect(report.traces).toMatchObject({ consumed: 2, steps: 3 });
  });

  test("一条轨迹都没读到时不给百分比，也不当作 0%", () => {
    const report = computeCoverage(scope, []);
    expect(report.status).toBe("no-traces");
    expect(report.space.visited).toBe(0);
    expect(report.space.percent).toBeNull();
    expect(coverageSummaryLine(report)).toContain("没有可用轨迹");
    expect(coverageSummaryLine(report)).not.toContain("0.0%");
  });

  test("只有 repro 轨迹（不存状态）时空间通道报查不了，action 通道照常", () => {
    const report = computeCoverage(scope, [
      reproTrace("grid-fixture", [{ channel: "grid", command: "move_east", stateHash: "aa" }]),
    ]);
    expect(report.status).toBe("unverified");
    expect(report.space.percent).toBeNull();
    expect(report.unverified).toEqual([{ channel: "space", reason: "NO_STATE_FIELD" }]);
    expect(report.actionTypes.visited).toBe(1);
    expect(report.variety.distinctStateHashes).toBe(1);
    expect(coverageMarkdown(report)).toContain("查不了");
  });

  test("走到声明外的格子 = 范围与轨迹不符，不偷偷改分母", () => {
    const report = computeCoverage(scope, [caseTrace([{ x: 0, y: 0 }, { x: 3, y: 0 }], [{ command: "move_east" }])]);
    expect(report.status).toBe("scope-mismatch");
    expect(report.mismatches.map(item => item.kind)).toContain("CELL_OUT_OF_SCOPE");
    expect(report.space.declared).toBe(6);
  });

  test("站到声明为不可达的格子上 = SCOPE_MISMATCH（墙不该能站人）", () => {
    const walled = { ...scope, space: { kind: "grid", width: 3, height: 2, unreachable: [{ x: 1, y: 1 }] } };
    const report = computeCoverage(walled, [caseTrace([{ x: 0, y: 1 }, { x: 1, y: 1 }], [{ command: "move_east" }])]);
    expect(report.status).toBe("scope-mismatch");
    expect(report.mismatches.map(item => item.kind)).toContain("OCCUPIED_UNREACHABLE");
    expect(report.space.declared).toBe(5);
  });

  test("未声明的动作与交互对象同样算范围不符", () => {
    const report = computeCoverage(scope, [
      caseTrace([{ x: 0, y: 0 }], [{ command: "move_north" }, { command: "interact", targetId: "chest-z" }]),
    ]);
    expect(report.status).toBe("scope-mismatch");
    expect(report.mismatches.map(item => item.kind).sort()).toEqual(["UNDECLARED_ACTION", "UNDECLARED_INTERACTABLE"]);
    expect(report.mismatches.every(item => item.source.includes("result.json"))).toBe(true);
  });

  test("别的游戏的轨迹是跳过，不是范围错误", () => {
    const report = computeCoverage(scope, [
      caseTrace([{ x: 0, y: 0 }], [{ command: "move_east" }]),
      reproTrace("l6", [{ channel: "ui", type: "move_to", target: "Token_S1_A" }]),
      caseTrace([{ x: 0, y: 0 }], [{ command: "move_east" }], { gameId: null }),
    ]);
    expect(report.status).toBe("covered");
    expect(report.traces.consumed).toBe(1);
    expect(report.traces.skippedByReason).toEqual({ FOREIGN_TARGET: 1, UNKNOWN_TARGET: 1 });
    expect(report.mismatches).toEqual([]);
  });

  test("人写的底线才算底线：没写就不设线，写了低于线才置红", () => {
    const traces = [caseTrace([{ x: 0, y: 0 }], [{ command: "move_east" }])];
    expect(computeCoverage(scope, traces).status).toBe("covered");
    const floored = { ...scope, floors: { space: 0.9 } };
    const report = computeCoverage(floored, traces);
    expect(report.status).toBe("below-floor");
    expect(report.floorBreaches).toEqual(["space"]);
    expect(report.space.percent).toBeCloseTo(16.7, 1);
  });

  test("显式声明交互对象为空 = N/A，不写成 0%", () => {
    const none = { ...scope, interactables: [] };
    const report = computeCoverage(none, [caseTrace([{ x: 0, y: 0 }], [{ command: "move_east" }])]);
    expect(report.interactables).toMatchObject({ declared: 0, visited: 0, percent: null });
    expect(coverageMarkdown(report)).toContain("N/A");
  });

  test("走到出口的轨迹单独记：格子属于可通关路径", () => {
    const report = computeCoverage(scope, [
      caseTrace([{ x: 0, y: 0 }, { x: 1, y: 0 }], [{ command: "move_east" }], { completed: true }),
      caseTrace([{ x: 2, y: 1 }], [{ command: "wait" }]),
    ]);
    expect(report.traces.completedRuns).toBe(1);
    if (report.space.kind !== "grid") throw new Error("应当是 grid 范围");
    expect(report.space.completedCells).toBe(2);
    expect(report.space.visited).toBe(3);
  });

  test("named_targets 范围：UI 轨迹的目标并集除以人的名单", () => {
    const uiScope = {
      version: "0.1", targetId: "l6",
      provenance: "测试用手写的 L6 命名目标表，只列三个。",
      space: { kind: "named_targets", targets: ["Token_S1_A", "Token_S2_B", "Token_S3_C"] },
      actionTypes: ["move_to", "reset"],
    };
    const report = computeCoverage(uiScope, [
      reproTrace("l6", [
        { channel: "ui", type: "move_to", target: "Token_S1_A", stateHash: "h1" },
        { channel: "ui", type: "reset", stateHash: "h2" },
      ]),
    ]);
    expect(report.status).toBe("covered");
    expect(report.space).toMatchObject({ kind: "named_targets", declared: 3, visited: 1 });
    expect(report.space.missing).toEqual(["Token_S2_B", "Token_S3_C"]);
    expect(report.actionTypes).toMatchObject({ declared: 2, visited: 2 });
    expect(report.interactables).toBeNull();
  });

  test("范围声明自相矛盾时直接拒绝，不静默纠正", () => {
    const bad = [
      { ...scope, space: { kind: "grid", width: 2, height: 2, unreachable: [{ x: 0, y: 0 }, { x: 0, y: 0 }] } },
      { ...scope, space: { kind: "grid", width: 2, height: 2, unreachable: [{ x: 5, y: 0 }] } },
      { ...scope, actionTypes: ["wait", "wait"] },
      { ...scope, interactables: ["chest-a", "chest-a"] },
      { ...scope, space: { kind: "named_targets", targets: ["A", "A"] } },
      { ...scope, space: { kind: "grid", width: 1, height: 1, unreachable: [{ x: 0, y: 0 }] } },
    ];
    for (const candidate of bad) expect(() => computeCoverage(candidate, [])).toThrow("COVERAGE_SCOPE_INVALID");
  });

  test("仓库里的示例范围能过 Schema，且分母与 model.ts 的地图一致", () => {
    const raw = JSON.parse(readFileSync(`${projectRoot}/examples/coverage-scope-grid.json`, "utf8")) as unknown;
    const parsed = CoverageScopeSchema.parse(raw);
    if (parsed.space.kind !== "grid") throw new Error("示例应当是 grid 范围");
    expect(parsed.space.width * parsed.space.height - parsed.space.unreachable.length).toBe(59);
    const report = computeCoverage(parsed, []);
    expect(report.status).toBe("no-traces");
    expect(report.space.declared).toBe(59);
  });
});
