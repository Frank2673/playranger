import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { runCampaign, runEpisode } from "../packages/runner/src/episode.ts";
import { RecoveryBudget } from "../packages/runner/src/recovery.ts";
import type { Planner } from "../packages/runner/src/policy.ts";
import type { RecoveryEvent } from "../packages/protocol/src/index.ts";

describe("有界三层恢复（策略测试替身）", () => {
  test("每层次数有限，不能无限自修正", () => {
    const budget = new RecoveryBudget();
    for (const level of ["L1", "L2", "L3"] as const) {
      expect(budget.request(level, "e", "change")?.level).toBe(level);
      expect(budget.request(level, "e", "change")).toBeNull();
    }
  });
  test("L1 重新观察，且格式重试计入模型预算", async () => {
    let attempts = 0;
    const notes: RecoveryEvent[] = [];
    const planner: Planner = {
      provider: { mode: "local-model", model: "test-double" },
      feedback: note => notes.push(note),
      plan: async observation => {
        if (++attempts === 1) throw new Error("MODEL_STALE_EVIDENCE");
        return { action: { command: "wait", targetId: null, durationTicks: 1 },
          reason: "observed", evidenceStateId: observation.stateId };
      },
    };
    const result = await runEpisode(new GameSession(createInitialState()), planner, { recovery: true, maxActions: 1 });
    expect(notes[0]!.level).toBe("L1");
    expect(result.modelCalls).toBe(2);
    expect(result.steps).toHaveLength(1);
  });
  test("L2 在重复受阻后把证据反馈给下一次规划", async () => {
    const initial = createInitialState();
    initial.player = { x: 3, y: 2 };
    let replanned = false;
    const planner: Planner = {
      provider: { mode: "local-model", model: "test-double" },
      feedback: event => { if (event.level === "L2") replanned = true; },
      plan: async observation => ({
        action: { command: replanned ? "move_south" : "move_east", targetId: null, durationTicks: 1 },
        reason: "fixture strategy", evidenceStateId: observation.stateId,
      }),
    };
    const result = await runEpisode(new GameSession(initial), planner, { recovery: true, maxActions: 3 });
    expect(result.recoveries[0]!.level).toBe("L2");
    expect(result.steps[2]!.transition.events[0]!.type).toBe("moved");
  });
  test("L3 新一轮独立轨迹，共享总预算，不覆盖前轮失败", async () => {
    const initial = createInitialState("normal");
    initial.player = { x: 3, y: 2 };
    let nextRound = false;
    const planner: Planner = {
      provider: { mode: "local-model", model: "test-double" },
      feedback: event => { if (event.level === "L3") nextRound = true; },
      plan: async observation => ({
        action: { command: nextRound ? "wait" : "move_east", targetId: null, durationTicks: 1 },
        reason: "fixture strategy", evidenceStateId: observation.stateId,
      }),
    };
    const campaign = await runCampaign(initial, planner, { maxActions: 7, maxModelCalls: 7 });
    expect(campaign.episodes).toHaveLength(2);
    expect(campaign.strategyEvents[0]!.level).toBe("L3");
    expect(campaign.episodes[0]!.initial.state.episodeId).not.toBe(campaign.episodes[1]!.initial.state.episodeId);
    expect(campaign.episodes.reduce((sum, episode) => sum + episode.steps.length, 0)).toBe(7);
    expect(campaign.episodes[0]!.error).toBe("PATH_RECOVERY_LIMIT");
  });
});
