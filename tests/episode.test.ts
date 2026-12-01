import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner, type Planner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { replay } from "../packages/runner/src/replay.ts";
import { LocalModelClient } from "../packages/runner/src/model-client.ts";

describe("发现、回放与真实来源标记", () => {
  test("规则探索器发现预置缺陷，不冒充 AI", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    expect(result.status).toBe("DEFECT_CONFIRMED");
    expect(result.provider.mode).toBe("baseline");
    expect(result.modelCalls).toBe(0);
    expect(result.steps.at(-1)!.assertions[0]!.passed).toBe(false);
    expect(replay(result).reproduced).toBe(true);
    const regression = replay(result, "normal");
    expect(regression.completed).toBe(true);
    expect(regression.violations).toBe(0);
  });
  test("正常版不误报", async () => {
    const result = await runEpisode(new GameSession(createInitialState("normal")), new BaselinePlanner());
    expect(result.status).not.toBe("DEFECT_CONFIRMED");
    expect(result.steps.flatMap(step => step.assertions).every(check => check.passed)).toBe(true);
  });
  test("动作预算明确截断", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner(), { maxActions: 1 });
    expect(result.status).toBe("BUDGET_TRUNCATED");
    expect(result.steps).toHaveLength(1);
  });
  test("取消后不执行新动作，也不报告通过", async () => {
    const abort = new AbortController();
    abort.abort();
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner(), { signal: abort.signal });
    expect(result.status).toBe("BUDGET_TRUNCATED");
    expect(result.error).toBe("CANCELLED");
    expect(result.steps).toHaveLength(0);
  });
  test("损坏的中间状态被同构建回放定位", async () => {
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    result.steps[1]!.after.coins += 5;
    expect(replay(result).divergenceIndex).toBe(1);
  });
  test("规划器忽略取消信号也能终止等待，不留下可执行动作", async () => {
    const abort = new AbortController();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const planner: Planner = {
      provider: { mode: "local-model", model: "uncooperative-test-double" },
      plan: () => { entered(); return new Promise(() => {}); },
    };
    const pending = runEpisode(new GameSession(createInitialState()), planner, { signal: abort.signal, maxMs: 60000 });
    await ready;
    abort.abort();
    const result = await pending;
    expect(result.error).toBe("CANCELLED");
    expect(result.steps).toHaveLength(0);
  });
  test("提交前日志等待期间取消，日志保留但动作不得执行", async () => {
    const abort = new AbortController();
    const session = new GameSession(createInitialState());
    const result = await runEpisode(session, new BaselinePlanner(), {
      signal: abort.signal, onSubmit: () => { abort.abort(); },
    });
    expect(result.error).toBe("CANCELLED");
    expect(result.steps).toHaveLength(0);
    expect(session.inspect().tick).toBe(0);
  });
  test("故障不被标为通过，错误内容不会泄露服务返回", async () => {
    const planner: Planner = {
      provider: { mode: "local-model", model: "test-double" },
      plan: async () => { throw new Error("untrusted server says credentials"); },
    };
    const result = await runEpisode(new GameSession(createInitialState()), planner);
    expect(result.status).toBe("ENVIRONMENT_FAILURE");
    expect(result.error).toBe("MODEL_OR_EXECUTION_ERROR");
    expect(result.modelCalls).toBe(1);
  });
  test("不允许无授权远程模型或 URL 内嵌凭据", () => {
    expect(() => new LocalModelClient({ baseUrl: "https://example.com/v1", model: "x" })).toThrow("CONSENT");
    expect(() => new LocalModelClient({ baseUrl: "http://user:pass@localhost:8000/v1", model: "x" })).toThrow("INVALID_MODEL_URL");
    expect(() => new LocalModelClient({ baseUrl: "http://example.com/v1", model: "x", allowRemote: true })).toThrow("TLS");
  });
});
