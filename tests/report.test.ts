import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { reportMarkdown } from "../packages/runner/src/report.ts";

describe("Evidence-based narrative", () => {
  test("describes actual transitions, violation and bounded alternatives without claiming a visual observation", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const report = reportMarkdown(result);
    expect(report).toContain("结构化状态，不是视觉观察");
    expect(report).toContain("第 4 步 / action-4 / chest.reward.once");
    expect(report).toContain("候选改法 A");
    expect(report).toContain("候选改法 B");
    expect(report).toContain("实际文件和行数未知");
  });
  test("an empty cancelled run is not reported as a completed test or an applied repair", async () => {
    const abort = new AbortController();
    abort.abort();
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner(), { signal: abort.signal });
    const report = reportMarkdown(result);
    expect(report).toContain("没有已提交步骤");
    expect(report).toContain("未生成自动修复");
    expect(report).not.toContain("候选改法 A");
  });
});
