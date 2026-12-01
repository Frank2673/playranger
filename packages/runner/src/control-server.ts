import { createServer } from "node:http";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createControlApi } from "./control-api.ts";
import { resolveRoot } from "./root.ts";
import { runsRoot } from "./paths.ts";
import { loadConfig } from "./config.ts";

const root = resolveRoot();
const port = Number(process.env.PLAYRANGER_CONTROL_PORT ?? 4331);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid control port");
const controls = createControlApi(root, runsRoot(root, loadConfig(root).config.runsDir));
const dist = await realpath(join(root, "dist")).catch(() => null);
if (!dist) throw new Error("Build the console first: npm run build");
const mime: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", svg: "image/svg+xml", png: "image/png", mp4: "video/mp4",
  json: "application/json; charset=utf-8", jsonl: "application/x-ndjson; charset=utf-8", md: "text/markdown; charset=utf-8",
};
const server = createServer((req, res) => {
  void (async () => {
    if (req.url?.startsWith("/api/agent/")) {
      req.url = req.url.slice("/api/agent".length);
      await controls.handler(req, res);
      return;
    }
    if (!req.headers.host || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host)
      || req.headers["sec-fetch-site"] === "cross-site") { res.writeHead(403); res.end(); return; }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); res.end(); return; }
    try {
      const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
      const requested = path === "/" ? "console.html" : path.slice(1);
      if (requested.includes("\\") || requested.includes("\0")) throw new Error("Invalid path");
      const candidate = resolve(dist!, requested);
      const rel = relative(dist!, candidate);
      if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("Outside dist");
      const actual = await realpath(candidate);
      const actualRel = relative(dist!, actual);
      if (actualRel.startsWith(`..${sep}`) || isAbsolute(actualRel) || actualRel === "..") throw new Error("Outside dist");
      const info = await lstat(candidate);
      if (info.isSymbolicLink() || !info.isFile() || info.size > 16_000_000) throw new Error("Invalid asset");
      const extension = requested.split(".").at(-1)!;
      if (!mime[extension]) throw new Error("Unsupported file");
      res.setHeader("Content-Type", mime[extension]!);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      res.end(req.method === "HEAD" ? undefined : await readFile(actual));
    } catch { res.writeHead(404); res.end("Not found"); }
  })().catch(() => { if (!res.writableEnded) { res.statusCode = 500; res.end("CONTROL_REQUEST_FAILED"); } });
});
server.requestTimeout = 10000;
server.headersTimeout = 10000;
server.on("error", () => { console.error("Control server cannot bind requested port."); process.exitCode = 1; });
server.listen(port, "127.0.0.1", () => console.log(`PlayRaanger control: http://127.0.0.1:${port}/`));
async function shutdown() {
  await controls.visualRuns.close();
  await controls.service.close();
  server.close();
  server.closeIdleConnections();
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
