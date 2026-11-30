import { afterEach, expect, test, vi } from "vitest";
import { importBatchLinks } from "../../packages/protocol/src/authorized-batch.ts";
const fixture = vi.hoisted(() => ({ calls: [] as string[], html: "", resources: {} as Record<string, { mime: string; body: string }> }));
vi.mock("../../packages/runner/src/authorized-network.ts", () => ({
  fetchPinnedStatic: vi.fn(async (url: string, _signal: AbortSignal, _max: number, onBytes?: (bytes: number) => void) => {
    fixture.calls.push(url);
    if (url === "https://game.example.test/demo/") { onBytes?.(Buffer.byteLength(fixture.html)); return { status: 200, mime: "text/html", body: Buffer.from(fixture.html) }; }
    const resource = fixture.resources[url];
    if (!resource) throw new Error("Test transport blocked");
    onBytes?.(Buffer.byteLength(resource.body));
    return { status: 200, mime: resource.mime, body: Buffer.from(resource.body) };
  }),
}));
import { inspectAuthorizedTarget } from "../../packages/runner/src/authorized-browser.ts";
afterEach(() => { fixture.calls.length = 0; fixture.resources = {}; fixture.html = ""; });
test("真实浏览器 + 明确传输替身：正常 Canvas 页面，不采集文字或截图", async () => {
  fixture.html = "<!doctype html><html><body><canvas width='100' height='100'></canvas><p>PRIVATE_MARKER_NOT_RECORDED</p></body></html>";
  const plan = importBatchLinks("https://game.example.test/demo/");
  const result = await inspectAuthorizedTarget(plan.targets[0]!, plan.budgetPerTarget, AbortSignal.timeout(12000));
  expect(result.status).toBe("inspection-completed");
  expect(result.canvasCount).toBe(1); expect(result.requests).toBe(1);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER_NOT_RECORDED");
  expect(fixture.calls).toEqual([plan.targets[0]!.url]);
}, 20000);
test("只有 CSP 拒绝业务请求时也必须报告受策略限制", async () => {
  fixture.html = "<!doctype html><html><body><canvas></canvas><script>fetch('/api/users').catch(() => {});</script></body></html>";
  const plan = importBatchLinks("https://game.example.test/demo/");
  const result = await inspectAuthorizedTarget(plan.targets[0]!, plan.budgetPerTarget, AbortSignal.timeout(12000));
  expect(result.status).toBe("policy-limited"); expect(result.blockedRequests).toBeGreaterThan(0);
  expect(fixture.calls).toHaveLength(1);
}, 20000);
test("页面试图 POST、读私密 API、跨站图、表单、弹窗和 WebSocket：上游只收到授权静态 GET", async () => {
  fixture.html = `<!doctype html><html><body><canvas width="100" height="100"></canvas>
    <img src="https://other.example.test/leak.png">
    <form action="https://game.example.test/api/delete" method="post"><input name="private" value="no" /></form>
    <script>
      fetch('/api/users').catch(() => {});
      fetch('/api/delete', {method:'POST', body:'private'}).catch(() => {});
      try { new WebSocket('wss://game.example.test/live'); } catch {}
      try { window.open('https://other.example.test/'); } catch {}
      try { document.forms[0].submit(); } catch {}
    </script></body></html>`;
  const plan = importBatchLinks("https://game.example.test/demo/");
  const result = await inspectAuthorizedTarget(plan.targets[0]!, plan.budgetPerTarget, AbortSignal.timeout(12000));
  expect(fixture.calls).toEqual([plan.targets[0]!.url]);
  expect(result.status).toBe("policy-limited");
  expect(result.blockedRequests).toBeGreaterThan(0);
}, 20000);
test("精确脚本白名单可加载，预算和 MIME 错误不会伪装通过", async () => {
  fixture.html = '<!doctype html><html><body><script src="/assets/game.js"></script></body></html>';
  fixture.resources["https://game.example.test/assets/game.js"] = { mime: "text/html", body: "wrong-content" };
  const plan = importBatchLinks("https://game.example.test/demo/");
  plan.targets[0]!.resources = [{ url: "https://game.example.test/assets/game.js", kind: "script", mime: "text/javascript" }];
  const result = await inspectAuthorizedTarget(plan.targets[0]!, plan.budgetPerTarget, AbortSignal.timeout(12000));
  expect(result.status).not.toBe("inspection-completed"); expect(result.resourceFailures).toBe(1);
  expect(fixture.calls).toHaveLength(2);
}, 20000);
test("正确静态脚本可创建 Canvas；一请求预算则阻断脚本，不绕过上限", async () => {
  fixture.html = '<!doctype html><html><body><script src="/assets/game.js"></script></body></html>';
  fixture.resources["https://game.example.test/assets/game.js"] = { mime: "text/javascript", body: "document.body.appendChild(document.createElement('canvas'))" };
  const plan = importBatchLinks("https://game.example.test/demo/");
  plan.targets[0]!.resources = [{ url: "https://game.example.test/assets/game.js", kind: "script", mime: "text/javascript" }];
  const result = await inspectAuthorizedTarget(plan.targets[0]!, plan.budgetPerTarget, AbortSignal.timeout(12000));
  expect(result.status).toBe("inspection-completed"); expect(result.canvasCount).toBe(1); expect(result.requests).toBe(2);
  fixture.calls.length = 0;
  const limited = await inspectAuthorizedTarget(plan.targets[0]!, { ...plan.budgetPerTarget, maxRequests: 1 }, AbortSignal.timeout(12000));
  expect(limited.status).toBe("policy-limited"); expect(limited.requests).toBe(1); expect(fixture.calls).toHaveLength(1);
}, 25000);
