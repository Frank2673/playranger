import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPatrolPlan, runPatrol } from "../../packages/runner/src/patrol.ts";

/** 故意混入三类报错：两条只差随机数的同类、一条独立类、一条夹带凭据的类。 */
const noisy = `<!doctype html><html><body>
  <canvas id="stage" width="320" height="240"></canvas>
  <div id="items"><span class="item">a</span><span class="item">b</span></div>
  <script>
    const ctx = document.querySelector('#stage').getContext('2d');
    function frame() { ctx.fillStyle = '#234'; ctx.fillRect(0, 0, 320, 240); requestAnimationFrame(frame); }
    requestAnimationFrame(frame);
    console.error('failed to load 1234567 at 2026-11-20T10:30:00.123Z');
    console.error('failed to load 9998888 at 2026-11-21T11:00:00.000Z');
    console.error('WebGL: INVALID_OPERATION: totally different problem');
    console.error('upload failed token=abc123SECRET to http://127.0.0.1:1/x?sig=TOPSECRET');
  </script></body></html>`;

/** 干净页面：只用于验证 query 目标与基线口径，不能被报错干扰状态。 */
const quiet = `<!doctype html><html><body>
  <canvas id="stage" width="320" height="240"></canvas>
</body></html>`;

async function withServer(page: string, run: (url: string) => Promise<void>): Promise<void> {
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/favicon.ico")) { res.writeHead(204); res.end(); return; }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(page);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture bind failed");
    await run(`http://127.0.0.1:${address.port}/`);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test("0.2 巡检道：错误类归并、运行期身份、帧时间、新断言与脱敏摘要", async () => {
  await withServer(noisy, async url => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-patrol-02-"));
    const plan = {
      version: "0.2", targetId: "patrol-02-fixture", targetKind: "test-fixture", buildLabel: "a", url,
      viewport: { width: 800, height: 600 }, readySelector: "#stage", timeoutMs: 15000,
      capture: { consoleText: true }, perf: { sampleMs: 800, frameBudgetMs: 50 },
      actions: [
        { type: "assert-visible", selector: "#stage" },
        { type: "assert-count", selector: ".item", equals: 2 },
        { type: "assert-not-visible", selector: "#absent" },
      ],
    };
    // 预检不启动浏览器，先给出预算余量与告警
    const dry = checkPatrolPlan(plan);
    expect(dry.assertionCount).toBe(3);
    expect(dry.budgetHeadroomMs).toBe(15000);
    expect(dry.perf).toEqual({ sampleMs: 800, frameBudgetMs: 50 });

    const outcome = await runPatrol(root, plan);
    const result = outcome.result;
    expect(result.version).toBe("0.2");
    expect(result.actions.every(action => action.status === "passed")).toBe(true);
    expect(result.assertionsExecuted).toBe(3);

    // 运行期身份：canvas 存在，且如实报告本机是不是软件光栅化
    expect(result.runtime?.canvas).toBe(true);
    expect(result.runtime?.gpu.renderer.length ?? 0).toBeGreaterThan(0);

    // 帧时间：采到帧；软件光栅化下不判红
    expect(result.perf?.sampledFrames ?? 0).toBeGreaterThan(0);
    expect(result.perf?.hardwareRepresentative).toBe(!result.runtime?.gpu.software);
    if (result.runtime?.gpu.software) expect(result.perf?.overBudget).toBe(false);
    expect(result.coverage.frameTiming).toBe(true);

    // 四条 console.error 归并成三类：只差随机数的两条合成一条计 2 次
    const consoleFindings = result.findings.filter(finding => finding.code === "CONSOLE_ERROR");
    expect(consoleFindings.map(finding => finding.occurrences).sort()).toEqual([1, 1, 2]);
    expect(consoleFindings.every(finding => finding.location.startsWith("console:"))).toBe(true);
    expect(new Set(consoleFindings.map(finding => finding.signature)).size).toBe(3);
    expect(result.errorClasses).toBe(3);

    // 分工：signature 负责归并（抹掉随机部分），excerpt 负责诊断（保留具体实例、只脱敏机密）
    const merged = consoleFindings.find(finding => finding.occurrences === 2)!;
    expect(merged.signature).toMatch(/^[a-f0-9]{12}$/);
    expect(merged.excerpt).toContain("1234567");

    const leaky = consoleFindings.find(finding => finding.excerpt?.includes("upload failed"))!;
    expect(leaky.excerpt).toContain("<credential-redacted>");
    expect(leaky.excerpt).not.toContain("abc123SECRET");
    expect(leaky.excerpt).not.toContain("TOPSECRET");

    const report = await readFile(join(outcome.directory, "report.md"), "utf8");
    for (const term of ["## 运行期身份", "## 帧时间", "报错类 3 类", "两者不能混读", "错误类指纹：", "脱敏摘要："]) {
      expect(report, `报告缺少「${term}」`).toContain(term);
    }
    expect(report).not.toContain("abc123SECRET");
    expect(report).not.toContain("TOPSECRET");

    // 不开 capture 时只留指纹，不留原文
    const silent = await runPatrol(root, { ...plan, capture: undefined, buildLabel: "silent" });
    expect(silent.result.findings.filter(finding => finding.code === "CONSOLE_ERROR")).toHaveLength(3);
    expect(silent.result.findings.every(finding => finding.excerpt === undefined)).toBe(true);
  });
});

test("canvas 缺失只对已声明的外部游戏判红，普通页面只记事实", async () => {
  const canvasFree = `<!doctype html><html><body><div id="ready">ok</div></body></html>`;
  await withServer(canvasFree, async url => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-patrol-canvas-"));
    const plan = {
      version: "0.2", targetId: "canvas-rule-fixture", targetKind: "test-fixture", buildLabel: "a", url,
      viewport: { width: 800, height: 600 }, readySelector: "#ready", timeoutMs: 15000,
      actions: [{ type: "assert-visible", selector: "#ready" }],
    };
    const fixture = await runPatrol(root, plan);
    expect(fixture.result.runtime?.canvas).toBe(false);
    expect(fixture.result.findings.map(finding => finding.code)).not.toContain("CANVAS_MISSING");
    expect(fixture.result.status).toBe("checks-passed");
    // 同一个页面，用户声明它是真实游戏，就得说清楚它根本没进入渲染
    const game = await runPatrol(root, { ...plan, targetKind: "external-game", buildLabel: "b" });
    expect(game.result.findings.map(finding => finding.code)).toContain("CANVAS_MISSING");
    expect(game.result.status).toBe("issues-found");
    const report = await readFile(join(game.directory, "report.md"), "utf8");
    expect(report).toContain("canvas：不存在");
  });
});

test("query 目标：白名单放行，换关卡拒绝对照，换构建仍可对照", async () => {
  await withServer(quiet, async url => {
    const root = await mkdtemp(join(tmpdir(), "playraanger-patrol-query-"));
    const base = {
      version: "0.2", targetId: "patrol-query-fixture", targetKind: "test-fixture", buildLabel: "a",
      url: `${url}?level=6`, urlParams: ["level"],
      viewport: { width: 800, height: 600 }, readySelector: "#stage", timeoutMs: 15000,
      actions: [{ type: "assert-visible", selector: "#stage" }],
    };
    const six = await runPatrol(root, base);
    expect(six.result.status).toBe("checks-passed");
    // 换关卡 = 换被测目标：拒绝比较，而不是给出假的「无回归」
    await expect(runPatrol(root, { ...base, url: `${url}?level=7`, buildLabel: "b" }, six.result))
      .rejects.toThrow("PATROL_BASELINE_INCOMPATIBLE");
    // 换构建标签仍可比较
    const compared = await runPatrol(root, { ...base, buildLabel: "b" }, six.result);
    expect(compared.result.comparison.status).toBe("compared");
    expect(compared.result.comparison.perf?.status).toBe("not-sampled");
    // 未声明的 query 键一律拒绝
    await expect(runPatrol(root, { ...base, url: `${url}?token=abc` }))
      .rejects.toThrow("VISUAL_CAPTURE_QUERY_NOT_ALLOWED");
  });
});
