import { afterEach, describe, expect, test } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const children: ChildProcess[] = [];
afterEach(async () => {
  await Promise.all(children.splice(0).map(child => new Promise<void>(resolve => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  })));
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("NO_FREE_PORT");
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

describe("control server static evidence", () => {
  test("JSON、JSONL 与 Markdown 证据可以下载且类型正确", async () => {
    const root = await mkdtemp(join(tmpdir(), "playranger-static-"));
    const directory = join(root, "dist", "evidence", "normal");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "report.json"), '{"status":"PASS"}');
    await writeFile(join(directory, "actions.jsonl"), '{"action":"move"}\n');
    await writeFile(join(directory, "report.md"), "# PASS\n");
    const port = await freePort();
    const child = spawn(process.execPath, ["--import", "tsx", "packages/runner/src/control-server.ts"], {
      cwd: process.cwd(),
      env: { ...process.env, PLAYRANGER_HOME: root, PLAYRANGER_CONTROL_PORT: String(port) },
      stdio: "ignore",
    });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        ready = (await fetch(`${base}/api/agent/capabilities`)).ok;
      } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(ready).toBe(true);
    try {
      for (const [name, type] of [["report.json", "application/json; charset=utf-8"], ["actions.jsonl", "application/x-ndjson; charset=utf-8"], ["report.md", "text/markdown; charset=utf-8"]]) {
        const response = await fetch(`${base}/evidence/normal/${name}`);
        expect(response.status, name).toBe(200);
        expect(response.headers.get("content-type"), name).toBe(type);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15000);
});
