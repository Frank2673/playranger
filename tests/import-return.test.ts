import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImport } from "../packages/runner/src/import-probe.ts";
import { WebGlAdapter } from "../packages/runner/src/webgl-adapter.ts";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("导入提前返回契约（HTTP/浏览器替身，不是实际游戏验收）", () => {
  test("health-only 不生成复现身份，也不启动浏览器", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html><canvas></canvas></html>", {
      headers: { "content-type": "text/html" },
    }));
    const open = vi.spyOn(WebGlAdapter, "open");
    const root = await mkdtemp(join(tmpdir(), "import-health-return-"));
    const result = await runImport("http://127.0.0.1:1/", root, { healthOnly: true });
    expect(result.reproId).toBeNull();
    expect(result.verifiedSame).toBeNull();
    expect(result.status).toBe("patrol-only");
    expect(open).not.toHaveBeenCalled();
  });
  test("HTTP 失败分支不伪造已执行或已复现字段", async () => {
    vi.stubGlobal("fetch", async () => new Response("unavailable", { status: 503 }));
    const root = await mkdtemp(join(tmpdir(), "import-http-return-"));
    const result = await runImport("http://127.0.0.1:1/", root);
    expect(result.status).toBe("blocked");
    expect(result.code).toBe("HTTP_ERROR");
    expect(result.reproId).toBeNull();
    expect(result.verifiedSame).toBeNull();
  });
  test("浏览器启动失败分支也保持完整返回契约", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html><canvas></canvas></html>"));
    vi.spyOn(WebGlAdapter, "open").mockRejectedValue(new Error("BROWSER_UNAVAILABLE"));
    const root = await mkdtemp(join(tmpdir(), "import-browser-return-"));
    const result = await runImport("http://127.0.0.1:1/", root);
    expect(result.status).toBe("blocked");
    expect(result.reproId).toBeNull();
    expect(result.verifiedSame).toBeNull();
  });
});
