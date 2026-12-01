import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPatrol, readPatrol } from "../../packages/runner/src/patrol.ts";

test("巡检对独立故障夹具捕获资源/脚本/断言错误并识别新回归", async () => {
  let broken = false;
  const server = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    if (req.url === "/missing.png") { res.writeHead(404); res.end(); return; }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><body>
      <button id="start">start</button><div id="count">0</div>
      ${broken ? '<img src="/missing.png" alt="missing">' : ""}
      <script>
        document.querySelector('#start').onclick=()=>document.querySelector('#count').textContent='${broken ? 2 : 1}';
        ${broken ? "setTimeout(()=>{throw new Error('fixture-error')},50);" : ""}
      </script></body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture bind failed");
    const root = await mkdtemp(join(tmpdir(), "playraanger-browser-patrol-"));
    const plan = {
      version: "0.1", targetId: "independent-fault-fixture", targetKind: "test-fixture", buildLabel: "normal",
      url: `http://127.0.0.1:${address.port}/`,
      viewport: { width: 800, height: 600 }, readySelector: "#start", timeoutMs: 15000,
      actions: [
        { type: "click", selector: "#start" }, { type: "wait", ms: 100 },
        { type: "assert-text", selector: "#count", equals: "1" },
      ],
    };
    const clean = await runPatrol(root, plan);
    expect(clean.result.status).toBe("checks-passed");
    expect(clean.result.targetId).not.toBe("Regex Realm");
    expect((await readPatrol(clean.directory)).evidence.length).toBe(4);
    broken = true;
    const faulty = await runPatrol(root, { ...plan, buildLabel: "faulty" }, clean.result);
    expect(faulty.result.status).toBe("issues-found");
    const codes = faulty.result.findings.map(item => item.code);
    expect(codes).toContain("RESOURCE_HTTP_ERROR");
    expect(codes).toContain("PAGE_ERROR");
    expect(codes).toContain("ASSERTION_FAILED");
    expect(faulty.result.comparison.introduced.length).toBeGreaterThanOrEqual(3);
    const report = await readFile(join(faulty.directory, "report.md"), "utf8");
    expect(report).toContain("具体测了什么");
    expect(report).toContain("不替换角色或地图");
    expect(report).not.toContain("fixture-error");
    await writeFile(join(faulty.directory, "frame-000.png"), "tampered");
    await expect(readPatrol(faulty.directory)).rejects.toThrow("PATROL_EVIDENCE_MISMATCH");
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
