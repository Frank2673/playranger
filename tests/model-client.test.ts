import { afterEach, describe, expect, test, vi } from "vitest";
import { createInitialState, observe } from "../apps/grid-game/src/game/model.ts";
import { LocalModelClient, type ModelCallAudit } from "../packages/runner/src/model-client.ts";
import { PlanSchema, planJsonSchema } from "../packages/protocol/src/index.ts";

afterEach(() => vi.unstubAllGlobals());
describe("模型适配协议（HTTP 测试替身，不计真实 AI 成绩）", () => {
  test("发送 Schema，只包含玩家可见状态，不含缺陷夹具", async () => {
    const observation = observe(createInitialState());
    const fetchMock = vi.fn(async (_url: unknown, options: RequestInit) => {
      const body = JSON.parse(options.body as string);
      const input = JSON.parse(body.messages[1].content);
      expect(input.observation.scenario).toBeUndefined();
      expect(input.observation.receipts).toBeUndefined();
      expect(body.response_format.type).toBe("json_schema");
      expect(options.redirect).toBe("error");
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        action: { command: "move_east", targetId: null, durationTicks: 1 },
        reason: "visible target", evidenceStateId: observation.stateId,
      }) } }] }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new LocalModelClient({ baseUrl: "http://127.0.0.1:8000/v1", model: "protocol-test-double" });
    expect((await client.plan(observation, [])).action.command).toBe("move_east");
    expect(fetchMock.mock.calls[0]![0]!.toString()).toBe("http://127.0.0.1:8000/v1/chat/completions");
  });
  test("格式合法仍拒绝不可执行动作", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      action: { command: "interact", targetId: "chest-b", durationTicks: 1 },
      reason: "unreachable", evidenceStateId: "episode-01:0",
    }) } }] })));
    const client = new LocalModelClient({ baseUrl: "http://localhost:8000/v1", model: "test-double" });
    await expect(client.plan(observe(createInitialState()), [])).rejects.toThrow("MODEL_ACTION_NOT_AVAILABLE");
  });
  test("非成功 HTTP 不回显服务端内容", async () => {
    vi.stubGlobal("fetch", async () => new Response("sensitive untrusted server content", { status: 500 }));
    const client = new LocalModelClient({ baseUrl: "http://localhost:8000/v1", model: "test-double" });
    await expect(client.plan(observe(createInitialState()), [])).rejects.toThrow("MODEL_HTTP_500");
  });
  test("响应过大拒绝解析", async () => {
    vi.stubGlobal("fetch", async () => new Response("a".repeat(300000)));
    const client = new LocalModelClient({ baseUrl: "http://localhost:8000/v1", model: "test-double" });
    await expect(client.plan(observe(createInitialState()), [])).rejects.toThrow("MODEL_RESPONSE_TOO_LARGE");
  });
  test("外部取消信号传递给模型请求", async () => {
    const abort = new AbortController();
    vi.stubGlobal("fetch", async (_url: unknown, options: RequestInit) => {
      expect(options.signal?.aborted).toBe(true);
      throw new DOMException("Aborted", "AbortError");
    });
    const client = new LocalModelClient({
      baseUrl: "http://localhost:8000/v1", model: "test-double", signal: abort.signal,
    });
    abort.abort();
    await expect(client.plan(observe(createInitialState()), [])).rejects.toThrow("Aborted");
  });
  test("真实传输层接受 image_url；审计不保存图像或认证头", async () => {
    const observation = observe(createInitialState());
    const audits: ModelCallAudit[] = [];
    vi.stubGlobal("fetch", async (_url: URL, options: RequestInit) => {
      const body = JSON.parse(options.body as string);
      expect(body.messages[0].content[0].type).toBe("image_url");
      return Response.json({
        model: "vision-test-double", usage: { prompt_tokens: 8, completion_tokens: 6 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
          action: observation.legalActions[0], reason: "test", evidenceStateId: observation.stateId,
        }) } }],
      });
    });
    const client = new LocalModelClient({
      baseUrl: "http://localhost:30000/v1", model: "vision-test-double",
      onAudit: event => { audits.push(event); },
    });
    await client.structured(PlanSchema, planJsonSchema, [{ role: "user",
      content: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }] }]);
    expect(audits[0]!.status).toBe("success");
    expect(audits[0]!.usage).toEqual({ promptTokens: 8, completionTokens: 6 });
    expect(JSON.stringify(audits)).not.toContain("base64");
    expect(JSON.stringify(audits)).not.toContain("Authorization");
  });
  test("截断响应不被计为有效计划，审计保留错误码", async () => {
    const audits: ModelCallAudit[] = [];
    vi.stubGlobal("fetch", async () => Response.json({
      model: "test", choices: [{ finish_reason: "length", message: { content: "{}" } }],
    }));
    const client = new LocalModelClient({ baseUrl: "http://localhost:30000/v1", model: "test",
      onAudit: event => { audits.push(event); } });
    await expect(client.plan(observe(createInitialState()), [])).rejects.toThrow("MODEL_OUTPUT_TRUNCATED");
    expect(audits[0]!.errorCode).toBe("MODEL_OUTPUT_TRUNCATED");
  });
});
