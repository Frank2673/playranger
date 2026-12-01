import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createControlApi, permittedLocalRequest } from "../packages/runner/src/control-api.ts";
afterEach(() => vi.unstubAllEnvs());
describe("本地控制 HTTP API", () => {
  test("视觉请求体时限不能杀掉超过五秒的推理（实际 HTTP 传输替身，非 VLM 效果）", async () => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-vision-http-"));
    const output = join(root, "runs");
    const directory = join(output, "visual-http-test");
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, "examples"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8i8AAAAASUVORK5CYII=", "base64");
    await writeFile(join(directory, "frame-000.png"), png);
    await writeFile(join(directory, "visual-evidence.json"), JSON.stringify({ version: "0.1", source: "user-supplied-frames",
      capturedAt: new Date().toISOString(), viewport: { width: 1, height: 1 }, references: [],
      frames: [{ id: "frame-000", file: "frame-000.png", sha256: createHash("sha256").update(png).digest("hex"), elapsedMs: 0, action: null }] }));
    await writeFile(join(root, "examples", "contract.json"), JSON.stringify({ version: "0.1", gameId: "http-test-fixture", target: "test-fixture",
      intentStatus: "needs-user-confirmation", desiredExperience: "transport test only", forbiddenChanges: [], preserve: ["input"], references: [],
      changeBudget: { allowedFiles: ["render.ts"], maxFiles: 1, maxChangedLines: 1, protectedFiles: [], requiredChecks: ["input"] } }));
    const model = createServer((req, res) => {
      req.resume();
      req.on("end", () => setTimeout(() => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ model: "vision-http-test-double", choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
          scenes: [{ frameId: "frame-000", description: "transport test double, not an actual visual observation",
            visibleElements: ["fixture"], limitations: "no real model" }], findings: [], untested: ["all game semantics"],
        }) } }] }));
      }, 5400));
    });
    await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
    const modelAddress = model.address();
    if (!modelAddress || typeof modelAddress === "string") throw new Error("Bind failed");
    vi.stubEnv("PLAYRANGER_VISION_MODEL_URL", `http://127.0.0.1:${modelAddress.port}/v1`);
    vi.stubEnv("PLAYRANGER_VISION_MODEL", "vision-http-test-double");
    vi.stubEnv("PLAYRANGER_VISION_API_KEY", "");
    const controls = createControlApi(root, output);
    const server = createServer((req, res) => { void controls.handler(req, res); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Bind failed");
    const url = `http://127.0.0.1:${address.port}`;
    try {
      const response = await fetch(`${url}/visual-review`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url },
        body: JSON.stringify({ caseId: "visual-http-test", contractFile: "examples/contract.json" }) });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.result.confirmedDefects).toBe(0);
      expect(body.result.automaticChanges).toBe(false);
      const audit = JSON.parse((await readFile(join(directory, body.reviewId, "model-calls.jsonl"), "utf8")).trim());
      expect(audit.status).toBe("success");
      expect(audit.elapsedMs).toBeGreaterThan(5000);
      expect(await readFile(join(directory, body.reviewId, "report.md"), "utf8")).toContain("transport test double");
    } finally {
      await controls.service.close();
      server.closeAllConnections(); model.closeAllConnections();
      await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => model.close(() => resolve()))]);
    }
  }, 20000);
  test("禁止跨站写请求、无 Origin 写请求和伪造 Host", () => {
    const req = (headers: Record<string, string>, method = "POST") => ({
      headers, method, socket: { remoteAddress: "127.0.0.1" },
    }) as Pick<IncomingMessage, "headers" | "method" | "socket">;
    expect(permittedLocalRequest(req({ host: "localhost:4331", origin: "https://evil.example" }))).toBe(false);
    expect(permittedLocalRequest(req({ host: "localhost:4331" }))).toBe(false);
    expect(permittedLocalRequest(req({ host: "evil.example", origin: "http://evil.example" }))).toBe(false);
    expect(permittedLocalRequest(req({ host: "localhost:4331", origin: "http://localhost:4331" }))).toBe(true);
  });
  test("视觉锁覆盖慢请求体与输入验证，失败后释放，不允许并发抢入", async () => {
    const output = await mkdtemp(join(tmpdir(), "playraanger-vision-lock-"));
    const controls = createControlApi(process.cwd(), output);
    let entered!: () => void;
    const received = new Promise<void>(resolve => { entered = resolve; });
    const server = createServer((req, res) => { void controls.handler(req, res); entered(); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Bind failed");
    const url = `http://127.0.0.1:${address.port}`;
    const first = httpRequest(`${url}/visual-review`, { method: "POST", headers: {
      "Content-Type": "application/json", Origin: url,
    } });
    const finished = new Promise<number>(resolve => first.on("response", res => {
      res.resume(); res.on("end", () => resolve(res.statusCode!));
    }));
    try {
      first.write("{");
      await received;
      const concurrent = await fetch(`${url}/visual-review`, { method: "POST", headers: {
        "Content-Type": "application/json", Origin: url,
      }, body: "{}" });
      expect(concurrent.status).toBe(409);
      expect((await concurrent.json()).error).toBe("VISION_BUSY");
      first.end("}");
      expect(await finished).toBe(400);
      const retry = await fetch(`${url}/visual-review`, { method: "POST", headers: {
        "Content-Type": "application/json", Origin: url,
      }, body: "{}" });
      expect(retry.status).toBe(400);
    } finally {
      first.destroy();
      await controls.service.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  test("实际 HTTP 启动、查询与校验证据，不含密钥与绝对目录", async () => {
    const root = process.cwd();
    const output = await mkdtemp(join(tmpdir(), "playraanger-control-http-"));
    const controls = createControlApi(root, output);
    const server = createServer((req, res) => { void controls.handler(req, res); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Bind failed");
    const url = `http://127.0.0.1:${address.port}`;
    try {
      const blocked = await fetch(`${url}/sessions`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://other.example" }, body: "{}" });
      expect(blocked.status).toBe(403);
      const start = await fetch(`${url}/sessions`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url },
        body: JSON.stringify({ gameId: "grid-fixture", targetKind: "test-fixture", provider: "baseline",
          scenario: "duplicate-reward", maxActions: 30, maxModelCalls: 30, maxMs: 5000 }) });
      expect(start.status).toBe(202);
      const initial = await start.json();
      const done = await controls.service.wait(initial.id);
      const evidence = await fetch(`${url}/cases/${done.caseId}`);
      expect(evidence.status).toBe(200);
      const body = await evidence.json();
      expect(body.result.status).toBe("DEFECT_CONFIRMED");
      expect(body.report).toContain("完整动作");
      const capabilities = await (await fetch(`${url}/capabilities`)).json();
      expect(capabilities.mockFallback).toBe(false);
      expect(JSON.stringify(capabilities)).not.toContain("API_KEY");
      expect(JSON.stringify(capabilities)).not.toContain(root);
    } finally {
      await controls.service.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
