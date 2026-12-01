import { beforeEach, describe, expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
const state = vi.hoisted(() => ({ addresses: [{ address: "8.8.8.8", family: 4 }], options: undefined as unknown,
  status: 200, headers: {} as Record<string, string>, body: "static-fixture", requested: 0 }));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => state.addresses) }));
vi.mock("node:https", () => ({ request: vi.fn((_url, options, callback) => {
  state.options = options; state.requested++;
  const req = new EventEmitter() as EventEmitter & { end(): void };
  req.end = () => queueMicrotask(() => {
    const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string>; destroy(error?: Error): void };
    res.statusCode = state.status; res.headers = { "content-type": "text/javascript", ...state.headers };
    res.destroy = error => { if (error) res.emit("error", error); };
    callback(res);
    res.emit("data", Buffer.from(state.body)); res.emit("end");
  });
  return req;
}) }));
import { fetchPinnedStatic, resolvePublicIPv4 } from "../packages/runner/src/authorized-network.ts";
import { lookup } from "node:dns/promises";
beforeEach(() => { state.addresses = [{ address: "8.8.8.8", family: 4 }]; state.requested = 0;
  state.status = 200; state.headers = {}; state.body = "static-fixture"; });
describe("远程静态传输（HTTP/DNS 替身，不访问第三方）", () => {
  test("DNS 不返回也能取消，不等待系统 DNS 超时", async () => {
    vi.mocked(lookup).mockImplementationOnce(() => new Promise(() => {}) as ReturnType<typeof lookup>);
    const abort = new AbortController();
    const pending = resolvePublicIPv4("game.example.test", abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow("BATCH_CANCELLED_OR_TIMEOUT");
    expect(state.requested).toBe(0);
  });
  test("DNS 有任何内网答案都拒绝，不发上游请求", async () => {
    state.addresses.push({ address: "127.0.0.1", family: 4 });
    await expect(fetchPinnedStatic("https://game.example.test/a.js", AbortSignal.timeout(1000), 1024)).rejects.toThrow("BATCH_ADDRESS_REJECTED");
    expect(state.requested).toBe(0);
  });
  test("连接绑定已验证地址，TLS 保留原域名，不转发凭据头", async () => {
    const result = await fetchPinnedStatic("https://game.example.test/a.js", AbortSignal.timeout(1000), 1024);
    expect(result.body.toString()).toBe("static-fixture");
    const options = state.options as { lookup: (host: string, args: object, callback: (error: unknown, address: string, family: number) => void) => void;
      headers: Record<string, string>; servername: string; method: string; agent: boolean };
    const resolved = vi.fn(); options.lookup("ignored.rebind.test", {}, resolved);
    expect(resolved).toHaveBeenCalledWith(null, "8.8.8.8", 4);
    expect(options.servername).toBe("game.example.test"); expect(options.method).toBe("GET");
    expect(options.agent).toBe(false);
    expect(Object.keys(options.headers).sort()).toEqual(["Accept", "Accept-Encoding", "User-Agent"]);
  });
  test.each([301, 302, 403, 500])("拒绝状态 %i，不跟随重定向", async status => {
    state.status = status;
    await expect(fetchPinnedStatic("https://game.example.test/a.js", AbortSignal.timeout(1000), 1024)).rejects.toThrow("BATCH_RESPONSE_REJECTED");
    expect(state.requested).toBe(1);
  });
  test("超字节预算拒绝，取消不发出请求", async () => {
    await expect(fetchPinnedStatic("https://game.example.test/a.js", AbortSignal.timeout(1000), 2)).rejects.toThrow("BATCH_BYTES_EXHAUSTED");
    state.requested = 0;
    await expect(fetchPinnedStatic("https://game.example.test/a.js", AbortSignal.abort(), 100)).rejects.toThrow();
    expect(state.requested).toBe(0);
  });
});
