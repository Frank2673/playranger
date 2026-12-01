import { createServer, request as httpRequest } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import type { VisualFrame, VisualRunReport } from "../packages/protocol/src/visual-agent.ts";
import type { VisualRunRequest } from "../packages/protocol/src/control.ts";
import { createControlApi } from "../packages/runner/src/control-api.ts";
import { VisualRunService } from "../packages/runner/src/visual-run-service.ts";
import { writeVisualEvidence } from "../packages/runner/src/visual-agent/evidence.ts";
import { getGameProfile } from "../packages/runner/src/visual-agent/profile.ts";
import type { RunVisualEpisodeOptions } from "../packages/runner/src/visual-agent/runtime.ts";

const roots: string[] = [];
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map(close => close().catch(() => undefined)));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "playranger-visual-run-api-"));
  roots.push(root);
  return root;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function png(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(9, 255);
  raw[0] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array()),
  ]);
}

async function frame(): Promise<VisualFrame> {
  const bytes = png();
  return {
    id: "frame-000001", binding: "grid-lab-browser", capturedAtMs: 1,
    width: 2, height: 1, sha256: createHash("sha256").update(bytes).digest("hex"),
    png: new Uint8Array(bytes),
  };
}

function reportFor(
  request: VisualRunRequest,
  options: RunVisualEpisodeOptions,
  status: VisualRunReport["status"],
  reason: string,
  initialFrameSha256: string,
): VisualRunReport {
  const seedPlan = getGameProfile(request.gameId).seedPlan(request.seed, request.fixture);
  return {
    schemaVersion: "1.0",
    taskId: options.runId,
    target: `${request.gameId}-browser`,
    startedAt: options.now ? new Date(options.now()).toISOString() : new Date(0).toISOString(),
    endedAt: options.now ? new Date(options.now()).toISOString() : new Date(1000).toISOString(),
    elapsedMs: 1000,
    status,
    reason,
    actions: status === "PASS" ? 3 : 0,
    attempts: status === "PASS" ? 3 : 0,
    illegalActions: 0,
    modelCalls: 0,
    provider: { mode: request.arm === "vlm" ? "local-model" : "baseline", model: "api-test" },
    checks: [],
    anomalies: [],
    branches: { branches: [] },
    evidence: {},
    metrics: { perceptionHz: 1, p95ActionLatencyMs: 10, loopProbability: 0, anomalyRecall: null },
    limitations: [],
    gameId: request.gameId,
    profileVersion: seedPlan.profileVersion,
    seed: request.seed,
    fixture: request.fixture,
    arm: request.arm,
    initialFrameSha256,
    layoutSha256: seedPlan.layoutSha256,
  };
}

async function writeEvidence(
  options: RunVisualEpisodeOptions,
  request: VisualRunRequest,
  report: VisualRunReport,
  visualFrame: VisualFrame,
): Promise<void> {
  const profile = getGameProfile(request.gameId);
  const writer = await writeVisualEvidence({
    outputDir: options.outputDir,
    profile,
    seedPlan: profile.seedPlan(request.seed, request.fixture),
    arm: request.arm,
  });
  await writer.frame(visualFrame);
  await writer.progress({ type: "status", atMs: 1, frameId: visualFrame.id, status: report.status, reason: report.reason });
  await writer.writeReport(report);
  await writer.finalize();
}

function completeRunner(request: VisualRunRequest, gate?: Promise<void>) {
  return async (options: RunVisualEpisodeOptions): Promise<VisualRunReport> => {
    const visualFrame = await frame();
    options.onProgress?.({
      runId: options.runId, phase: "capturing", frame: visualFrame,
      reading: null, plan: null, authorizedAction: null, oracleChecks: null,
    });
    await gate;
    const report = reportFor(request, options, "PASS", "verified", visualFrame.sha256);
    await writeEvidence(options, request, report, visualFrame);
    return report;
  };
}

async function startServer(request: VisualRunRequest, runner: (options: RunVisualEpisodeOptions) => Promise<VisualRunReport>) {
  const root = await temporaryRoot();
  const outputRoot = join(root, "runs");
  const visualRuns = new VisualRunService({ outputRoot, episodeRunner: runner });
  const controls = createControlApi(root, outputRoot, undefined, visualRuns);
  const server = createServer((req, res) => { void controls.handler(req, res); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Bind failed");
  const url = `http://127.0.0.1:${address.port}`;
  closers.push(async () => {
    await visualRuns.close();
    await controls.service.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return { url, visualRuns, request };
}

const request: VisualRunRequest = {
  gameId: "grid-lab", fixture: "normal", seed: 2, arm: "baseline",
  maxActions: 24, maxFrames: 200, timeoutMs: 300000,
};

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("WAIT_TIMEOUT");
}

function post(url: string, path: string, body: unknown) {
  return fetch(`${url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify(body),
  });
}

describe("visual run service API", () => {
  test("starts asynchronously, enforces one active run, and serves live frame, report, and verified evidence", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { url } = await startServer(request, completeRunner(request, gate));

    const first = await post(url, "/visual-runs", request);
    expect(first.status).toBe(202);
    const view = await first.json();
    expect(view).toMatchObject({
      state: "running", status: null, phase: "starting", reportAvailable: false, evidenceAvailable: false,
    });
    expect(view.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(view.request).toMatchObject({ gameId: "grid-lab", seed: 2, arm: "baseline" });

    const second = await post(url, "/visual-runs", request);
    expect(second.status).toBe(409);
    expect((await second.json()).error).toBe("VISUAL_RUN_BUSY");

    const earlyReport = await fetch(`${url}/visual-runs/${view.id}/report`);
    expect(earlyReport.status).toBe(409);
    expect((await earlyReport.json()).error).toBe("VISUAL_RUN_REPORT_NOT_READY");

    await waitFor(async () => (await fetch(`${url}/visual-runs/${view.id}/latest-frame`)).status === 200);

    release();
    await waitFor(async () => {
      const current = await (await fetch(`${url}/visual-runs/${view.id}`)).json();
      return current.state === "completed";
    });

    const running = await (await fetch(`${url}/visual-runs`)).json();
    expect(running).toHaveLength(1);
    expect(running[0]).toMatchObject({ id: view.id, state: "completed", status: "PASS" });
    expect(running[0].reportAvailable).toBe(true);
    expect(running[0].evidenceAvailable).toBe(true);

    const live = await fetch(`${url}/visual-runs/${view.id}/latest-frame`);
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toBe("image/png");
    expect(live.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await live.arrayBuffer()).equals(png())).toBe(true);

    const reportResponse = await fetch(`${url}/visual-runs/${view.id}/report`);
    expect(reportResponse.status).toBe(200);
    expect(reportResponse.headers.get("cache-control")).toBe("no-store");
    const report = await reportResponse.json();
    expect(report).toMatchObject({ taskId: view.id, status: "PASS", gameId: "grid-lab", seed: 2 });

    const evidence = await fetch(`${url}/visual-runs/${view.id}/evidence`);
    expect(evidence.status).toBe(200);
    expect(evidence.headers.get("content-type")).toBe("application/zip");
    expect(evidence.headers.get("cache-control")).toBe("no-store");
    const zipBytes = Buffer.from(await evidence.arrayBuffer());
    expect(zipBytes.length).toBeGreaterThan(0);
    expect(zipBytes.subarray(0, 2).toString("utf8")).toBe("PK");

    const listed = await fetch(`${url}/visual-runs`);
    expect(listed.headers.get("cache-control")).toBe("no-store");
  });

  test("resolves each profile's page path from the request origin", async () => {
    const signalRequest: VisualRunRequest = { ...request, gameId: "signal-sort", fixture: "normal" };
    const seen: Array<string | undefined> = [];
    const root = await temporaryRoot();
    const visualRuns = new VisualRunService({
      outputRoot: join(root, "runs"),
      episodeRunner: async options => {
        seen.push(options.baseUrl);
        return reportFor(options.profile.id === "signal-sort" ? signalRequest : request,
          options, "PASS", "verified", "a".repeat(64));
      },
    });
    closers.push(() => visualRuns.close());
    const grid = await visualRuns.start(request, { origin: "http://127.0.0.1:9999" });
    await waitFor(async () => visualRuns.get(grid.id).state !== "running");
    const signal = await visualRuns.start(signalRequest, { origin: "http://127.0.0.1:9999" });
    await waitFor(async () => visualRuns.get(signal.id).state !== "running");
    expect(seen).toEqual([
      "http://127.0.0.1:9999/",
      "http://127.0.0.1:9999/examples/web-onboarding/signal-sort.html",
    ]);
  });

  test("rejects cross-origin, foreign-host, malformed, oversized, unknown, and non-UUID requests", async () => {
    const { url } = await startServer(request, async () => { throw new Error("SHOULD_NOT_RUN"); });

    const crossOrigin = await fetch(`${url}/visual-runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify(request),
    });
    expect(crossOrigin.status).toBe(403);

    const foreignHost = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(`${url}/visual-runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "evil.example", Origin: "http://evil.example" },
      }, res => { res.resume(); resolve(res.statusCode!); });
      req.on("error", reject);
      req.end(JSON.stringify(request));
    });
    expect(foreignHost).toBe(403);

    const malformed = await post(url, "/visual-runs", { gameId: "grid-lab" });
    expect(malformed.status).toBe(400);

    const oversized = await fetch(`${url}/visual-runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ ...request, padding: "x".repeat(17000) }),
    });
    expect(oversized.status).toBe(400);

    const unknown = await fetch(`${url}/visual-runs/00000000-0000-4000-8000-000000000000`);
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error).toBe("VISUAL_RUN_NOT_FOUND");

    const nonUuid = await fetch(`${url}/visual-runs/not-a-uuid`);
    expect(nonUuid.status).toBe(400);
  });

  test("cancels an active run through its abort signal and records STOPPED without relabeling the arm", async () => {
    let aborted = false;
    const { url, visualRuns } = await startServer(request, async options => {
      const visualFrame = await frame();
      options.onProgress?.({
        runId: options.runId, phase: "capturing", frame: visualFrame,
        reading: null, plan: null, authorizedAction: null, oracleChecks: null,
      });
      await new Promise<void>(resolve => {
        if (options.signal?.aborted) { aborted = true; resolve(); return; }
        options.signal?.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true });
      });
      const stopped = reportFor({ ...request, arm: "vlm" }, options, "STOPPED", "VISUAL_RUN_CANCELLED", visualFrame.sha256);
      return stopped;
    });

    const started = await (await post(url, "/visual-runs", { ...request, arm: "vlm" })).json();
    expect(started.request.arm).toBe("vlm");
    const cancelled = await post(url, `/visual-runs/${started.id}/cancel`, {});
    expect(cancelled.status).toBe(202);
    await waitFor(async () => (await visualRuns.get(started.id)).state === "cancelled");
    const view = await visualRuns.get(started.id);
    expect(view.status).toBe("STOPPED");
    expect(view.request.arm).toBe("vlm");
    expect(view.providerFallback).toBe(false);
    expect(aborted).toBe(true);
  });

  test("reports a provider failure as failed INCONCLUSIVE without a baseline fallback", async () => {
    const { url } = await startServer(request, async options => {
      const visualFrame = await frame();
      options.onProgress?.({
        runId: options.runId, phase: "capturing", frame: visualFrame,
        reading: null, plan: null, authorizedAction: null, oracleChecks: null,
      });
      return reportFor({ ...request, arm: "vlm" }, options, "INCONCLUSIVE", "MODEL_PROVIDER_FAILURE: offline", visualFrame.sha256);
    });

    const started = await (await post(url, "/visual-runs", { ...request, arm: "vlm" })).json();
    await waitFor(async () => {
      const current = await (await fetch(`${url}/visual-runs/${started.id}`)).json();
      return current.state !== "running";
    });
    const view = await (await fetch(`${url}/visual-runs/${started.id}`)).json();
    expect(view).toMatchObject({
      state: "failed", status: "INCONCLUSIVE", errorCode: null, providerFallback: false,
    });
    expect(view.reason).toContain("MODEL_PROVIDER_FAILURE");
    expect(view.request.arm).toBe("vlm");
  });

  test("rejects frame, report, and evidence downloads before they exist", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const visualRuns = new VisualRunService({
      outputRoot: join(await temporaryRoot(), "runs"),
      episodeRunner: async options => {
        await gate;
        return reportFor(request, options, "PASS", "verified", "a".repeat(64));
      },
    });
    const view = await visualRuns.start(request);
    expect(() => visualRuns.latestFrame(view.id)).toThrow("VISUAL_RUN_FRAME_NOT_READY");
    await expect(visualRuns.report(view.id)).rejects.toThrow("VISUAL_RUN_REPORT_NOT_READY");
    await expect(visualRuns.evidence(view.id)).rejects.toThrow("VISUAL_RUN_REPORT_NOT_READY");
    release();
    await waitFor(async () => (await visualRuns.get(view.id)).state !== "running");
    await visualRuns.close();
  });

  test("closes cleanly by aborting active runs and rejecting new starts", async () => {
    let aborted = false;
    const visualRuns = new VisualRunService({
      outputRoot: join(await temporaryRoot(), "runs"),
      episodeRunner: async options => {
        await new Promise<void>(resolve => options.signal?.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
        return reportFor(request, options, "STOPPED", "VISUAL_RUN_CANCELLED", "a".repeat(64));
      },
    });
    const view = await visualRuns.start(request);
    await visualRuns.close();
    expect(aborted).toBe(true);
    const closed = await visualRuns.get(view.id);
    expect(closed.state).toBe("cancelled");
    await expect(visualRuns.start(request)).rejects.toThrow("VISUAL_RUN_SERVICE_CLOSED");
    await visualRuns.close();
  });
});
