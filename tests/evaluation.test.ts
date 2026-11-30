import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { evaluateSGLang } from "../packages/runner/src/evaluation.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { runCampaign } from "../packages/runner/src/episode.ts";
import type { Planner } from "../packages/runner/src/policy.ts";
afterEach(() => vi.unstubAllGlobals());
describe("预登记实测与分轮预算", () => {
  test("缺服务只生成阻塞记录，不制造 8 次实验或改善结果", async () => {
    const root = await mkdtemp(join(tmpdir(), "playranger-eval-"));
    const fetchStub = vi.fn();
    vi.stubGlobal("fetch", fetchStub);
    const result = await evaluateSGLang(root);
    expect(result.status).toBe("blocked");
    expect(result.rows).toHaveLength(0);
    expect(fetchStub).not.toHaveBeenCalled();
    const protocol = JSON.parse(await readFile(join(result.directory, "protocol.json"), "utf8"));
    expect(protocol.modes).toEqual(["none", "L1", "L1-L2", "L1-L2-L3"]);
    expect(await readFile(join(result.directory, "report.md"), "utf8")).toContain("未运行任何自主探索");
  });
  test("预算结束仍为 L3 预留第二轮，总动作调用预算不增加", async () => {
    const planner: Planner = {
      provider: { mode: "local-model", model: "budget-test-double" },
      plan: async obs => ({ action: { command: "wait", targetId: null, durationTicks: 1 },
        reason: "test", evidenceStateId: obs.stateId }),
    };
    const result = await runCampaign(createInitialState("normal"), planner, { maxActions: 6, maxModelCalls: 6 });
    expect(result.episodes).toHaveLength(2);
    expect(result.episodes.map(episode => episode.steps.length)).toEqual([3, 3]);
    expect(result.strategyEvents[0]!.level).toBe("L3");
    expect(result.episodes.reduce((sum, episode) => sum + episode.modelCalls, 0)).toBe(6);
    expect(new GameSession(result.episodes[0]!.initial.state).inspect().tick).toBe(0);
  });
  test("关闭 L3 时不暗中再开一轮", async () => {
    const planner: Planner = {
      provider: { mode: "baseline", model: "test" },
      plan: async obs => ({ action: { command: "wait", targetId: null, durationTicks: 1 },
        reason: "test", evidenceStateId: obs.stateId }),
    };
    const result = await runCampaign(createInitialState(), planner, { strategyRecovery: false, recovery: false, maxActions: 4 });
    expect(result.episodes).toHaveLength(1);
    expect(result.strategyEvents).toHaveLength(0);
    expect(result.episodes[0]!.steps).toHaveLength(4);
  });
});
