import { describe, expect, test } from "vitest";
import { classifyCapability, classifyHealth } from "../packages/runner/src/import-probe.ts";

const health = (overrides: Partial<Parameters<typeof classifyHealth>[0]> = {}) => classifyHealth({
  httpStatus: 200,
  contentType: "text/html; charset=utf-8",
  body: "<html><canvas id=c></canvas><script src=\"Build/WebGL.loader.js\"></script></html>",
  finalUrl: "https://example.com/game/",
  fetchError: null,
  ...overrides,
});

describe("一键导入三次探测（P0）", () => {
  test("正常 WebGL 页面通过健康探测", () => {
    const result = health();
    expect(result.ok).toBe(true);
    expect(result.code).toBe("OK_STATE_READY");
  });

  test("非 HTML（如下载文件/JSON）判 URL_NOT_WEBGL", () => {
    const result = health({ contentType: "application/json", body: "{}" });
    expect(result.code).toBe("URL_NOT_WEBGL");
  });

  test("HTML 但没有 canvas/Unity 标记也判 URL_NOT_WEBGL", () => {
    const result = health({ body: "<html><body>普通网页</body></html>" });
    expect(result.code).toBe("URL_NOT_WEBGL");
  });

  test("401/403 判 AUTH_REQUIRED；重定向到登录页同样", () => {
    expect(health({ httpStatus: 401 }).code).toBe("AUTH_REQUIRED");
    expect(health({ httpStatus: 403 }).code).toBe("AUTH_REQUIRED");
    expect(health({ finalUrl: "https://example.com/login?next=/game" }).code).toBe("AUTH_REQUIRED");
  });

  test("网络/CORS 失败与 HTTP 错误分开报", () => {
    expect(health({ fetchError: "fetch failed" }).code).toBe("NETWORK_OR_CORS");
    expect(health({ httpStatus: 500, body: "" }).code).toBe("HTTP_ERROR");
  });

  test("能力探测：有桥且 legalActions 非空才算 state-ready", () => {
    expect(classifyCapability({ legalActions: ["a", "b"] }).ok).toBe(true);
    expect(classifyCapability({ legalActions: [] }).code).toBe("NOT_READY");
    expect(classifyCapability(null).code).toBe("NOT_READY");
  });

  test("legalActions 只保留字符串项，并限量", () => {
    const many = Array.from({ length: 80 }, (_, index) => `a${index}`);
    const result = classifyCapability({ legalActions: [...many, 1, null] });
    expect(result.ok).toBe(true);
    expect(result.legalActions).toHaveLength(50);
    expect(result.legalActions.every(item => typeof item === "string")).toBe(true);
  });
});
