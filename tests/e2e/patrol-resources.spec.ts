import { expect, test } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPatrol, runPatrol } from "../../packages/runner/src/patrol.ts";
import { PatrolResultSchema } from "../../packages/runner/src/patrol-schema.ts";

/**
 * 临时同源故障夹具：按 pathname 返回四种真值，全部 200/同源，
 * 不需要被测游戏方提供任何接口。四个用例覆盖规格要求的四类场景。
 */
/** 页面只请求计划声明会用到的资源，避免无关请求（如空响应 abort）污染「正常页不误报」用例。 */
const pageFor = (assets: string[]): string => `<!doctype html><html><body>
  <div id="ready">ok</div>
  <script>
    // 用 fetch 触发资源请求（不解码，避免图片解码失败额外产出 console.error）。
    // 请求结束后才插入 #loaded：断言等它可见，即可保证 response 事件已经发生。
    Promise.allSettled(${JSON.stringify(assets)}.map(path => fetch(path))).then(() => {
      const marker = document.createElement('div');
      marker.id = 'loaded';
      marker.textContent = 'done';
      document.body.appendChild(marker);
    });
  </script>
</body></html>`;

async function withFixture(assets: string[], run: (url: string) => Promise<void>): Promise<void> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (path === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(pageFor(assets));
      return;
    }
    if (path === "/assets/good.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); // 8 字节 PNG 魔数，非空
      return;
    }
    if (path === "/assets/wrong.png") {
      // 真实事故：200 但被 SPA 回退成 HTML 错误页，旧的 status 判定看不见。
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body>ResourceFallbackPage</body></html>");
      return;
    }
    if (path === "/assets/empty.png") {
      // 显式声明 0 字节：真实静态服务器返回空文件通常带这个头。
      // 浏览器 CDP 对空响应体没有 resource data，body() 取不到，靠它作为真值证据。
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": "0" });
      res.end();
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture bind failed");
    await run(`http://127.0.0.1:${address.port}/`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const basePlan = (url: string) => ({
  version: "0.2", targetId: "patrol-resource-truth", targetKind: "test-fixture", buildLabel: "a", url,
  viewport: { width: 800, height: 600 }, readySelector: "#ready", timeoutMs: 20000,
  actions: [
    { type: "assert-visible", selector: "#ready" },
    { type: "assert-visible", selector: "#loaded" },
  ],
});

const TRUTH_CODES = ["REQUIRED_RESOURCE_MISSING", "RESOURCE_TYPE_MISMATCH", "RESOURCE_EMPTY_BODY"];

test("资源真值层：MIME 不符 / 空字节 / 从未请求三码都被真实浏览器检出", async () => {
  await withFixture(["/assets/good.png", "/assets/wrong.png", "/assets/empty.png"], async url => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-patrol-truth-"));
    const plan = {
      ...basePlan(url),
      resources: { required: [
        { path: "/assets/good.png", mime: "image/png" },
        { path: "/assets/wrong.png", mime: "image/png" },
        { path: "/assets/empty.png", mime: "image/png" },
        { path: "/assets/never.png", mime: "image/png" },
      ] },
    };
    const outcome = await runPatrol(root, plan);
    const result = outcome.result;

    expect(result.coverage.resourceContent).toBe(true);
    expect(result.resourceTruth).toEqual({
      required: 4, observed: 3, missing: 1, typeMismatch: 1, emptyBody: 1, captureIncomplete: 0,
    });
    expect(result.actions.every(action => action.status === "passed")).toBe(true);
    expect(result.assertionsExecuted).toBe(2);

    const codes = result.findings.map(finding => finding.code);
    expect(codes).toContain("RESOURCE_TYPE_MISMATCH");
    expect(codes).toContain("RESOURCE_EMPTY_BODY");
    expect(codes).toContain("REQUIRED_RESOURCE_MISSING");
    // 正常资源不能被误报
    expect(result.findings.some(finding => finding.location.includes("/assets/good.png")
      && TRUTH_CODES.includes(finding.code))).toBe(false);
    // 三码都是产品缺陷，结论不能是 checks-passed
    expect(result.status).toBe("issues-found");

    const mismatch = result.findings.find(finding => finding.code === "RESOURCE_TYPE_MISMATCH")!;
    expect(mismatch.observed).toContain("text/html");
    expect(mismatch.expected).toContain("image/png");
    const empty = result.findings.find(finding => finding.code === "RESOURCE_EMPTY_BODY")!;
    expect(empty.observed).toContain("0 字节");

    // 正文绝不写入产物
    const rawResult = await readFile(join(outcome.directory, "result.json"), "utf8");
    expect(rawResult).not.toContain("ResourceFallbackPage");
    expect(rawResult).not.toContain("<!doctype html>");
    const report = await readFile(join(outcome.directory, "report.md"), "utf8");
    for (const term of ["## 资源真值", "声明必需资源 4 条", "整轮命中", "未请求 1 条",
      "MIME 不符 1 条", "空字节 1 条", "不判断美术是否正确"]) {
      expect(report, `报告缺少「${term}」`).toContain(term);
    }
    expect(report).not.toContain("ResourceFallbackPage");

    // 结果与证据完整性
    expect(PatrolResultSchema.parse(result).resourceTruth?.required).toBe(4);
    expect((await readPatrol(outcome.directory)).resourceTruth?.missing).toBe(1);
    expect(result.limitations.join("\n")).toContain("不解析资源内容");
  });
});

test("正常资源不误报：只声明健康资源时结论为 checks-passed", async () => {
  await withFixture(["/assets/good.png"], async url => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-patrol-truth-clean-"));
    const plan = { ...basePlan(url), resources: { required: [{ path: "/assets/good.png", mime: "image/png" }] } };
    const outcome = await runPatrol(root, plan);
    const result = outcome.result;

    expect(result.coverage.resourceContent).toBe(true);
    expect(result.resourceTruth).toEqual({
      required: 1, observed: 1, missing: 0, typeMismatch: 0, emptyBody: 0, captureIncomplete: 0,
    });
    expect(result.findings.filter(finding => TRUTH_CODES.includes(finding.code))).toHaveLength(0);
    expect(result.status).toBe("checks-passed");
  });
});
