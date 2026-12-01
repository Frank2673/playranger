import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { SessionIdSchema, VisualJobSchema, VisualRunRequestSchema } from "../../protocol/src/control.ts";
import { SessionService } from "./session-service.ts";
import { readArtifact, modelBuildHash, withinRoot } from "./artifact.ts";
import { reportMarkdown } from "./report.ts";
import { boundedJson, loadReviewImages } from "./visual-evidence.ts";
import { DesignContractSchema } from "./design-contract.ts";
import { LocalModelClient, modelOptionsFromEnv, safeModelError } from "./model-client.ts";
import { reviewImages, visualMarkdown } from "./visual-review.ts";
import { VisualRunService } from "./visual-run-service.ts";

export function permittedLocalRequest(req: Pick<IncomingMessage, "headers" | "method" | "socket">): boolean {
  const host = req.headers.host;
  if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return false;
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) return false;
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  return req.method === "GET" || origin === `http://${host}`;
}
async function optionalBodyJson(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  if (!req.headers["content-type"] && !req.headers["content-length"]) return undefined;
  if (req.headers["content-length"] === "0") return undefined;
  return (await bodyJson(req)) as Record<string, unknown>;
}
async function bodyJson(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("JSON_REQUIRED");
  let bytes = 0;
  const chunks: Buffer[] = [];
  const deadline = setTimeout(() => { req.destroy(); }, 5000);
  try {
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > 16384) throw new Error("CONTROL_BODY_TOO_LARGE");
    chunks.push(data);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { clearTimeout(deadline); }
}
export function createControlApi(
  root: string,
  outputRoot: string,
  service = new SessionService(root, outputRoot),
  visualRuns = new VisualRunService({ outputRoot }),
) {
  let visionBusy = false;
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, value: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(JSON.stringify(value));
    };
    const sendBytes = (status: number, contentType: string, bytes: Uint8Array, headers: Record<string, string> = {}) => {
      if (res.destroyed || res.writableEnded) return;
      res.statusCode = status;
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      res.end(bytes);
    };
    if (!permittedLocalRequest(req)) { send(403, { error: "LOCAL_ORIGIN_REQUIRED" }); return; }
    const path = (req.url ?? "").split("?")[0]!;
    try {
      if (req.method === "GET" && path === "/capabilities") { send(200, service.capabilities()); return; }
      if (req.method === "GET" && path === "/sessions") { send(200, service.list()); return; }
      if (req.method === "GET" && path === "/history/sessions") {
        const query = new URL(req.url ?? "", "http://127.0.0.1").searchParams;
        const includeInterrupted = query.get("includeInterrupted");
        send(200, await service.listHistory({
          limit: query.has("limit") ? Number(query.get("limit")) : undefined,
          state: query.get("state") ?? undefined,
          gameId: query.get("gameId") ?? undefined,
          includeInterrupted: includeInterrupted === null ? undefined : includeInterrupted === "true",
        }));
        return;
      }
      if (req.method === "POST" && path === "/sessions") {
        send(202, await service.start(await bodyJson(req))); return;
      }
      const item = /^\/sessions\/(session-[a-f0-9-]{36})(\/cancel|\/resume)?$/.exec(path);
      if (item) {
        const id = SessionIdSchema.parse(item[1]);
        if (req.method === "GET" && !item[2]) {
          send(200, service.has(id) ? service.get(id) : await service.getHistoryEntry(id));
          return;
        }
        if (req.method === "POST" && item[2] === "/cancel") {
          await bodyJson(req); send(202, service.cancel(id)); return;
        }
        if (req.method === "POST" && item[2] === "/resume") {
          send(202, await service.resume(id, await optionalBodyJson(req))); return;
        }
      }
      if (path === "/visual-runs" && req.method === "GET") { send(200, visualRuns.list()); return; }
      if (path === "/visual-runs" && req.method === "POST") {
        const request = VisualRunRequestSchema.parse(await bodyJson(req));
        send(202, await visualRuns.start(request, { origin: `http://${req.headers.host}` }));
        return;
      }
      const visualRun = /^\/visual-runs\/([^/]+)(\/cancel|\/latest-frame|\/report|\/evidence)?$/.exec(path);
      if (visualRun) {
        const id = z.string().uuid().parse(visualRun[1]);
        const action = visualRun[2];
        if (req.method === "GET" && !action) { send(200, visualRuns.get(id)); return; }
        if (req.method === "POST" && action === "/cancel") {
          await bodyJson(req); send(202, visualRuns.cancel(id)); return;
        }
        if (req.method === "GET" && action === "/latest-frame") {
          const frame = visualRuns.latestFrame(id);
          sendBytes(200, "image/png", frame.png);
          return;
        }
        if (req.method === "GET" && action === "/report") { send(200, await visualRuns.report(id)); return; }
        if (req.method === "GET" && action === "/evidence") {
          const evidence = await visualRuns.evidence(id);
          sendBytes(200, "application/zip", await readFile(evidence.path), {
            "Content-Disposition": `attachment; filename="${id}.zip"`,
            "X-Evidence-Sha256": evidence.sha256,
          });
          return;
        }
      }
      if (path.startsWith("/visual-runs/")) throw new Error("VISUAL_RUN_ID_INVALID");
      const artifact = /^\/cases\/(case-[a-f0-9-]{36})$/.exec(path);
      if (req.method === "GET" && artifact) {
        const directory = await withinRoot(outputRoot, artifact[1]!);
        const result = await readArtifact(directory, await modelBuildHash(root));
        send(200, { result, report: reportMarkdown(result) }); return;
      }
      if (req.method === "GET" && path === "/visual-inputs") {
        await mkdir(outputRoot, { recursive: true });
        const names = await readdir(outputRoot, { withFileTypes: true });
        send(200, names.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && /^visual-[A-Za-z0-9-]{1,80}$/.test(entry.name))
          .map(entry => entry.name).sort().slice(-30)); return;
      }
      if (req.method === "POST" && path === "/visual-review") {
        if (visionBusy) { send(409, { error: "VISION_BUSY" }); return; }
        visionBusy = true;
        try {
        const input = VisualJobSchema.parse(await bodyJson(req));
        // 先校验源图片/契约，绝不把 URL 或任意文件读取交给模型。
        const directory = await withinRoot(outputRoot, input.caseId);
        const contract = DesignContractSchema.parse(await boundedJson(await withinRoot(root, input.contractFile)));
        const images = await loadReviewImages(directory, contract);
        const abort = new AbortController();
        res.on("close", () => { if (!res.writableEnded) abort.abort(); });
        if (res.destroyed) abort.abort();
        const reviewId = `review-${randomUUID()}`;
        const output = join(directory, reviewId);
        try {
          await mkdir(output);
          await writeFile(join(output, "contract.json"), JSON.stringify(contract, null, 2), { flag: "wx" });
          const client = new LocalModelClient({
            ...modelOptionsFromEnv("vision"), signal: abort.signal,
            onAudit: event => appendFile(join(output, "model-calls.jsonl"), JSON.stringify(event) + "\n"),
          });
          const result = await reviewImages(client, contract, images);
          await writeFile(join(output, "review.json"), JSON.stringify(result, null, 2), { flag: "wx" });
          const report = visualMarkdown(result);
          await writeFile(join(output, "report.md"), report, { flag: "wx" });
          send(200, { reviewId, result, report });
        } catch (error) {
          const code = safeModelError(error);
          try {
            await writeFile(join(output, "blocked.json"), JSON.stringify({ status: "blocked", errorCode: code, modelEffectVerified: false }), { flag: "wx" });
          } catch { /* 目录写入故障由 HTTP 错误表达，不谎称报告已保存。 */ }
          send(503, { status: "blocked", error: code, reviewId, automaticChanges: false });
        }
        } finally { visionBusy = false; }
        return;
      }
      send(404, { error: "CONTROL_ROUTE_NOT_FOUND" });
    } catch (error) {
      const code = safeModelError(error);
      const status = error instanceof z.ZodError || error instanceof SyntaxError ? 400
        : ["SESSION_BUSY", "SESSION_HISTORY_LIMIT", "SESSION_NOT_RESUMABLE",
          "RESUME_STATE_CONFLICT", "RESUME_BUDGET_EXHAUSTED",
          "VISUAL_RUN_BUSY", "VISUAL_RUN_REPORT_NOT_READY", "VISUAL_RUN_FRAME_NOT_READY",
          "VISUAL_RUN_SERVICE_CLOSED"].includes(code) ? 409
          : (error as NodeJS.ErrnoException)?.code === "ENOENT"
            || code === "SESSION_NOT_FOUND" || code === "VISUAL_RUN_NOT_FOUND" ? 404
            : code.startsWith("MODEL_NOT_CONFIGURED") ? 503 : 400;
      send(status, { error: code, mockFallback: false });
    }
  };
  return { handler, service, visualRuns };
}
