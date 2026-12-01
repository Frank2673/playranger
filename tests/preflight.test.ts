import { afterEach, describe, expect, test, vi } from "vitest";
import { checkSGLang } from "../packages/runner/src/preflight.ts";
afterEach(() => vi.unstubAllGlobals());
const options = { baseUrl: "http://127.0.0.1:30000/v1", model: "fixture-model" };
describe("SGLang 接入预检（HTTP 替身，不是真模型）", () => {
  test("没有配置时不调用 fetch、不用基线替代", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await checkSGLang();
    expect(result.status).toBe("blocked");
    expect(result.checks[0]!.error).toBe("MODEL_NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  test("核对健康、模型列表、原生信息和动作烟测", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: URL, init?: RequestInit) => {
      calls.push(input.pathname);
      if (input.pathname === "/health") return new Response("OK");
      if (input.pathname === "/v1/models") return Response.json({ data: [{ id: options.model }] });
      if (input.pathname === "/get_model_info") return Response.json({ is_generation: true, model_path: options.model });
      const payload = JSON.parse(init!.body as string);
      const observation = JSON.parse(payload.messages[1].content).observation;
      return Response.json({ model: options.model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        action: observation.legalActions[0], reason: "test double", evidenceStateId: observation.stateId,
      }) } }] });
    });
    const result = await checkSGLang(options);
    expect(result.status).toBe("ready");
    expect(result.hardware).toBe("not_verified");
    expect(result.backend).toBe("sglang-native-api-reported");
    expect(calls).not.toContain("/get_server_info");
  });
  test("服务只兼容 chat API 不等于已核实 SGLang", async () => {
    vi.stubGlobal("fetch", async (input: URL) => {
      if (input.pathname === "/health") return new Response("OK");
      if (input.pathname === "/v1/models") return Response.json({ data: [{ id: options.model }] });
      return new Response("not supported", { status: 404 });
    });
    const result = await checkSGLang(options);
    expect(result.status).toBe("blocked");
    expect(result.smokeActionValid).toBe(false);
  });
  test("服务没有目标权重，不自动选别的模型", async () => {
    vi.stubGlobal("fetch", async (input: URL) => input.pathname === "/health"
      ? new Response("OK") : Response.json(input.pathname === "/v1/models"
        ? { data: [{ id: "different-model" }] } : { is_generation: true, model_path: "different-model" }));
    const result = await checkSGLang(options);
    expect(result.status).toBe("blocked");
    expect(result.checks.find(check => check.id === "served-model")!.error).toBe("REQUESTED_MODEL_NOT_SERVED");
  });
});
