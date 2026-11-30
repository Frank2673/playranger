import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  VisualEvidenceProgressSchema,
  VisualModelCallAuditSchema,
  type EvidenceSink,
  type VisualFrame,
  type VisualModelCallAudit,
  type VisualRunReport,
} from "../packages/protocol/src/visual-agent.ts";
import { openGridLabScreenTarget } from "../packages/runner/src/visual-agent/browser-target.ts";
import { createVisualEvidence, writeVisualEvidence } from "../packages/runner/src/visual-agent/evidence.ts";
import { FrameSampler } from "../packages/runner/src/visual-agent/frame-source.ts";
import { BrowserInputDriver } from "../packages/runner/src/visual-agent/input.ts";

const playwright = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("@playwright/test", () => ({ chromium: { launch: playwright.launch } }));

const roots: string[] = [];
const PROFILE = {
  id: "signal-sort" as const,
  version: "1.0.0",
  task: "完成三轮信号匹配，并验证每次提交只计一次分数",
  viewport: { width: 1440, height: 1050 },
  limitations: ["screen-only fixture"],
};
const SEED_PLAN = {
  gameId: "signal-sort" as const,
  profileVersion: "1.0.0",
  seed: 7,
  fixture: "duplicate-submit",
  layoutSha256: "b".repeat(64),
  layout: { rounds: ["blue", "red", "blue"] },
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "playranger-visual-evidence-"));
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

function encodePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height, 255);
  for (let y = 0; y < height; y++) raw[y * (width * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function visualFrame(sequence = 1, png = encodePng(2, 1)): VisualFrame {
  return {
    id: `frame-${String(sequence).padStart(6, "0")}`,
    binding: "grid-lab-browser",
    capturedAtMs: sequence,
    width: 2,
    height: 1,
    sha256: sha256(png),
    png: new Uint8Array(png),
  };
}

function runReport(overrides: Partial<VisualRunReport> = {}): VisualRunReport {
  return {
    schemaVersion: "1.0",
    taskId: "grid-lab.reward-once.v1",
    target: "grid-lab-browser",
    startedAt: "2026-11-30T00:00:00.000Z",
    endedAt: "2026-11-30T00:00:01.000Z",
    elapsedMs: 1000,
    status: "PASS",
    reason: "Visible reward sequence matched.",
    actions: 2,
    modelCalls: 0,
    provider: { mode: "baseline", model: "rule-based" },
    checks: [],
    anomalies: [],
    branches: { branches: [] },
    evidence: {},
    metrics: { perceptionHz: 4, p95ActionLatencyMs: 10, loopProbability: 0, anomalyRecall: null },
    limitations: [],
    ...overrides,
  };
}

describe("VisualEvidenceWriter", () => {
  test("preserves action/frame call order and writes independently verifiable relative-path hashes", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const first = visualFrame(1);
    const second = visualFrame(2);

    await Promise.all([
      writer.frame(first),
      writer.action({ sequence: 1, kind: "key", key: "ArrowRight" }),
      writer.frame(second),
      writer.action({ sequence: 2, kind: "pointer", x: 822, y: 994 }),
    ]);
    const actionsBytes = await readFile(join(root, "actions.jsonl"));
    await writer.writeReport(runReport({
      checks: [{ id: "reward", status: "pass", frameIds: [first.id, second.id], detail: "0 -> 15 -> 15" }],
      evidence: {
        "frames/frame-000001.png": first.sha256,
        "frames/frame-000002.png": second.sha256,
        "actions.jsonl": sha256(actionsBytes),
      },
    }));
    await writer.finalize();

    const actions = (await readFile(join(root, "actions.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(actions.map(event => event.sequence)).toEqual([1, 2]);
    expect((await readdir(join(root, "frames"))).sort()).toEqual(["frame-000001.png", "frame-000002.png"]);
    expect(await readFile(join(root, "frames/frame-000001.png"))).toEqual(Buffer.from(first.png));
    expect(await readFile(join(root, "frames/frame-000002.png"))).toEqual(Buffer.from(second.png));

    const manifestText = await readFile(join(root, "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestText);
    expect(manifestText).not.toContain(root);
    expect(manifest.files.map((file: { path: string }) => file.path)).toEqual(expect.arrayContaining([
      "actions.jsonl", "frames/frame-000001.png", "frames/frame-000002.png", "report.json", "report.md",
    ]));
    for (const file of manifest.files as { path: string; sha256: string; bytes: number }[]) {
      expect(isAbsolute(file.path)).toBe(false);
      expect(file.path).not.toContain("\\");
      expect(file.path).not.toContain(root);
      const bytes = await readFile(join(root, file.path));
      expect(file.sha256).toBe(sha256(bytes));
      expect(file.bytes).toBe(bytes.length);
    }
    expect(JSON.parse(await readFile(join(root, "report.json"), "utf8"))).toEqual(runReport({
      checks: [{ id: "reward", status: "pass", frameIds: [first.id, second.id], detail: "0 -> 15 -> 15" }],
      evidence: {
        "frames/frame-000001.png": first.sha256,
        "frames/frame-000002.png": second.sha256,
        "actions.jsonl": sha256(actionsBytes),
      },
    }));
  });

  test.each(["../escape.png", "frames/../../escape.png", "/absolute.png", "C:/escape.png", "frames\\escape.png"])(
    "rejects unsafe report evidence path %s",
    async evidencePath => {
      const writer = await createVisualEvidence(await temporaryRoot());
      await expect(writer.writeReport(runReport({ evidence: { [evidencePath]: "a".repeat(64) } })))
        .rejects.toThrow("VISUAL_EVIDENCE_PATH_INVALID");
    },
  );

  test("rejects a frames directory symlink before writing outside the run root", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    await symlink(outside, join(root, "frames"), process.platform === "win32" ? "junction" : "dir");
    await expect(createVisualEvidence(root)).rejects.toThrow("VISUAL_EVIDENCE_SYMLINK");
    expect(await readdir(outside)).toEqual([]);
  });

  test("sanitizes control characters and renders report status, checks, evidence, and limitations", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const frame = visualFrame();
    await writer.frame(frame);
    await writer.action({ note: "a\u0000b\nc", nested: { value: "d\u001be\u007ff" } });
    await writer.writeReport(runReport({
      reason: "reward\u0000 once\nonly",
      checks: [{ id: "reward-check", status: "pass", frameIds: [frame.id], detail: "coins\u001bstable" }],
      evidence: { "frames/frame-000001.png": frame.sha256 },
      limitations: ["screen-only\u007f fixture"],
    }));
    await writer.finalize();

    const action = JSON.parse((await readFile(join(root, "actions.jsonl"), "utf8")).trim());
    expect(action).toEqual({ note: "a?b?c", nested: { value: "d?e?f" } });
    const report = JSON.parse(await readFile(join(root, "report.json"), "utf8"));
    expect(report.reason).toBe("reward? once?only");
    expect(report.checks[0].detail).toBe("coins?stable");
    expect(report.limitations).toEqual(["screen-only? fixture"]);
    const markdown = await readFile(join(root, "report.md"), "utf8");
    expect(markdown).toContain("**PASS**");
    expect(markdown).toContain("reward-check");
    expect(markdown).toContain("coins?stable");
    expect(markdown).toContain("`frames/frame-000001.png`");
    expect(markdown).toContain("screen-only? fixture");
    expect(markdown).not.toContain("\u0000");
    expect(markdown).not.toContain("\u001b");
    expect(markdown).not.toContain("\u007f");
  });

  test("caps persisted frames at 200 and records bounded truncation", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const png = encodePng(2, 1);
    const frames = Array.from({ length: 201 }, (_, index) => visualFrame(index + 1, png));
    await Promise.all(frames.map(frame => writer.frame(frame)));
    await writer.writeReport(runReport({
      status: "INCONCLUSIVE",
      reason: "FRAME_BUDGET_EXHAUSTED",
      evidence: {
        "frames/frame-000001.png": frames[0]!.sha256,
        "frames/frame-000200.png": frames[199]!.sha256,
      },
    }));
    await writer.finalize();

    expect(await readdir(join(root, "frames"))).toHaveLength(200);
    const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
    expect(manifest.frameCount).toBe(200);
    expect(manifest.framesTruncated).toBe(true);
    expect(manifest.droppedFrameCount).toBe(1);
    expect(manifest.droppedFrames).toEqual(["frame-000201"]);
  });

  test("rejects a PASS report when frames were dropped at the evidence cap", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const png = encodePng(2, 1);
    const frames = Array.from({ length: 201 }, (_, index) => visualFrame(index + 1, png));
    await Promise.all(frames.map(frame => writer.frame(frame)));
    await writer.writeReport(runReport({
      evidence: { "frames/frame-000001.png": frames[0]!.sha256 },
    }));
    await expect(writer.finalize()).rejects.toThrow("VISUAL_EVIDENCE_FRAMES_TRUNCATED");
    await expect(access(join(root, "manifest.json"))).rejects.toThrow();
  });

  test("writes Profile/Seed metadata, typed progress, and VLM-only model audits", async () => {
    const root = await temporaryRoot();
    const writer = await writeVisualEvidence({
      outputDir: root, profile: PROFILE, seedPlan: SEED_PLAN, arm: "vlm",
    });
    expect(JSON.parse(await readFile(join(root, "profile.json"), "utf8"))).toEqual({
      schemaVersion: "1.0", ...PROFILE,
    });
    expect(JSON.parse(await readFile(join(root, "seed.json"), "utf8"))).toEqual({
      schemaVersion: "1.0", ...SEED_PLAN,
    });

    const frame = visualFrame();
    await writer.frame(frame);
    await writer.progress({ type: "reading", atMs: 10, frameId: frame.id, reading: {
      sceneId: "signal-sort", binding: frame.binding, frameId: frame.id, capturedAtMs: 10,
      ready: true, confidence: 1, player: null, tick: 1, coins: 0, hasKey: null,
      controls: {}, fixture: null, anomalies: [], round: 1, signal: "blue", selected: null, resolved: false,
    } });
    await writer.progress({ type: "plan", atMs: 11, frameId: frame.id, plan: {
      subgoalId: "round-1", action: null, reason: "VISUAL_EVIDENCE_NOT_READY", complete: false,
    } });
    await writer.progress({ type: "action", atMs: 12, frameId: frame.id, action: { result: "rejected" } });
    await writer.progress({ type: "oracle", atMs: 13, frameId: frame.id, oracleChecks: [] });
    await writer.progress({ type: "status", atMs: 14, frameId: null, status: "INCONCLUSIVE", reason: "MODEL_PROVIDER_FAILURE" });
    const modelAudit: VisualModelCallAudit = {
      requestId: "request-1", requestedModel: "vision-test", responseModel: "vision-test",
      elapsedMs: 10, status: "success" as const, errorCode: null, finishReason: "stop",
      usage: { promptTokens: 100, completionTokens: 20 },
    };
    await writer.modelCall(modelAudit);
    await writer.writeReport(runReport({
      status: "INCONCLUSIVE", reason: "MODEL_PROVIDER_FAILURE", modelCalls: 1,
      provider: { mode: "local-model", model: "vision-test" },
      gameId: PROFILE.id, profileVersion: PROFILE.version, seed: SEED_PLAN.seed,
      fixture: SEED_PLAN.fixture, arm: "vlm", layoutSha256: SEED_PLAN.layoutSha256,
      modelUsage: {
        calls: 1, successes: 1, failures: 0, timeouts: 0, aborts: 0,
        promptTokens: 100, completionTokens: 20, totalTokens: 120, planningLatencyP95Ms: 10,
      },
      cost: { estimatedUsd: null, reason: "LOCAL_HARDWARE_NOT_METERED" },
    }));
    await writer.finalize();

    const progress = (await readFile(join(root, "progress.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(progress.map(event => event.type)).toEqual(["reading", "plan", "action", "oracle", "status"]);
    expect(progress.map(event => event.sequence)).toEqual([1, 2, 3, 4, 5]);
    for (const event of progress) expect(VisualEvidenceProgressSchema.parse(event)).toEqual(event);
    const audits = (await readFile(join(root, "model-calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(audits).toEqual([modelAudit]);
    expect(VisualModelCallAuditSchema.parse(audits[0])).toEqual(modelAudit);
    const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
    expect(manifest.files.map((file: { path: string }) => file.path)).toEqual(expect.arrayContaining([
      "profile.json", "seed.json", "progress.jsonl", "model-calls.jsonl", "report.json", "report.md",
    ]));
  });

  test("does not create a model-calls file for baseline evidence", async () => {
    const root = await temporaryRoot();
    const writer = await writeVisualEvidence({
      outputDir: root, profile: PROFILE, seedPlan: SEED_PLAN, arm: "baseline",
    });
    await writer.writeReport(runReport({
      gameId: PROFILE.id, profileVersion: PROFILE.version, seed: SEED_PLAN.seed,
      fixture: SEED_PLAN.fixture, arm: "baseline", layoutSha256: SEED_PLAN.layoutSha256,
    }));
    await writer.finalize();
    await expect(access(join(root, "model-calls.jsonl"))).rejects.toThrow();
  });

  test("rejects finalization when a report references a missing frame", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const frame = visualFrame();
    await writer.frame(frame);
    await writer.writeReport(runReport({
      checks: [{ id: "missing", status: "unknown", frameIds: ["frame-missing"], detail: "No screenshot was persisted." }],
      evidence: { "frames/frame-000001.png": frame.sha256 },
    }));
    await expect(writer.finalize()).rejects.toThrow("VISUAL_EVIDENCE_MISSING_FRAME");
    await expect(access(join(root, "manifest.json"))).rejects.toThrow();
  });

  test("rejects a report evidence hash that does not match the artifact", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    const frame = visualFrame();
    await writer.frame(frame);
    await writer.writeReport(runReport({ evidence: { "frames/frame-000001.png": "a".repeat(64) } }));
    await expect(writer.finalize()).rejects.toThrow("VISUAL_EVIDENCE_HASH_MISMATCH");
  });

  test("rejects frames whose declared hash does not match their PNG bytes", async () => {
    const writer = await createVisualEvidence(await temporaryRoot());
    await expect(writer.frame({ ...visualFrame(), sha256: "a".repeat(64) })).rejects.toThrow("VISUAL_EVIDENCE_FRAME_HASH");
  });

  test("requires a report before finalization and makes successful finalization idempotent", async () => {
    const root = await temporaryRoot();
    const writer = await createVisualEvidence(root);
    await expect(writer.finalize()).rejects.toThrow("VISUAL_EVIDENCE_REPORT_MISSING");
    await writer.writeReport(runReport());
    await Promise.all([writer.finalize(), writer.finalize()]);
    await expect(writer.action({ late: true })).rejects.toThrow("VISUAL_EVIDENCE_FINALIZED");
    expect(JSON.parse(await readFile(join(root, "manifest.json"), "utf8")).frameCount).toBe(0);
  });
});

interface BrowserDoubleOptions {
  screenshot?: (call: number) => Promise<Buffer>;
  fixture?: "normal" | "duplicate-reward";
  onContextClose?: () => void;
}

function installBrowserDouble(options: BrowserDoubleOptions = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const stats = { activeScreenshots: 0, maxActiveScreenshots: 0, contextCloses: 0, browserCloses: 0 };
  let screenPng: Buffer | undefined;
  let screenshotCalls = 0;
  let pageErrorListener: ((error: Error) => void) | undefined;
  const page = new Proxy({
    then: undefined,
    goto: async (url: string, gotoOptions: unknown) => { calls.push({ method: "goto", args: [url, gotoOptions] }); },
    on: (event: string, listener: (error: Error) => void) => {
      calls.push({ method: "on", args: [event] });
      if (event === "pageerror") pageErrorListener = listener;
    },
    screenshot: async (screenshotOptions: unknown) => {
      calls.push({ method: "screenshot", args: [screenshotOptions] });
      stats.activeScreenshots++;
      stats.maxActiveScreenshots = Math.max(stats.maxActiveScreenshots, stats.activeScreenshots);
      try {
        if (options.screenshot) return await options.screenshot(++screenshotCalls);
        return Buffer.from(screenPng ??= await readFile(new URL(`./fixtures/visual-agent/${options.fixture ?? "normal"}.png`, import.meta.url)));
      } finally {
        stats.activeScreenshots--;
      }
    },
    keyboard: {
      down: async (key: string) => { calls.push({ method: "keyboard.down", args: [key] }); },
      up: async (key: string) => { calls.push({ method: "keyboard.up", args: [key] }); },
      press: async (key: string) => { calls.push({ method: "keyboard.press", args: [key] }); },
    },
    mouse: {
      move: async (x: number, y: number) => { calls.push({ method: "mouse.move", args: [x, y] }); },
      down: async (options: unknown) => { calls.push({ method: "mouse.down", args: [options] }); },
      up: async (options: unknown) => { calls.push({ method: "mouse.up", args: [options] }); },
      click: async (x: number, y: number) => { calls.push({ method: "mouse.click", args: [x, y] }); },
    },
  } as Record<string, unknown>, {
    get(target, property: string) {
      if (!(property in target)) throw new Error(`FORBIDDEN_PAGE_API:${property}`);
      return target[property];
    },
  });
  const context = {
    newPage: async () => page,
    close: async () => { stats.contextCloses++; options.onContextClose?.(); },
  };
  const browser = {
    newContext: async (contextOptions: unknown) => { calls.push({ method: "newContext", args: [contextOptions] }); return context; },
    close: async () => { stats.browserCloses++; },
  };
  playwright.launch.mockReset();
  playwright.launch.mockImplementation(async (launchOptions: unknown) => {
    calls.push({ method: "launch", args: [launchOptions] });
    return browser;
  });
  return {
    calls,
    stats,
    emitPageError: (message: string) => pageErrorListener?.(new Error(message)),
  };
}

describe("openGridLabScreenTarget", () => {
  beforeEach(() => playwright.launch.mockReset());

  test("opens the screen-only fixture with bounded navigation, fixed viewport, and preserved query parameters", async () => {
    const fake = installBrowserDouble({ fixture: "duplicate-reward" });
    const saved: VisualFrame[] = [];
    const evidence: EvidenceSink = { frame: async frame => { saved.push(frame); }, action: async () => {} };
    const target = await openGridLabScreenTarget({
      url: "http://127.0.0.1:4317/grid?visual=old&scenario=old&keep=yes#game",
      fixture: "duplicate-reward",
      evidence,
    });

    expect(fake.calls.find(call => call.method === "launch")?.args[0]).toEqual(expect.objectContaining({ channel: "msedge", headless: true }));
    expect(fake.calls.find(call => call.method === "newContext")?.args[0]).toEqual(expect.objectContaining({
      viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 1,
    }));
    const navigation = fake.calls.find(call => call.method === "goto")!;
    const navigated = new URL(navigation.args[0] as string);
    expect(navigated.pathname).toBe("/grid");
    expect(navigated.searchParams.get("keep")).toBe("yes");
    expect(navigated.searchParams.getAll("visual")).toEqual(["1"]);
    expect(navigated.searchParams.getAll("scenario")).toEqual(["duplicate-reward"]);
    expect(navigated.hash).toBe("#game");
    expect(navigation.args[1]).toEqual(expect.objectContaining({ waitUntil: "commit", timeout: expect.any(Number) }));
    expect((navigation.args[1] as { timeout: number }).timeout).toBeGreaterThan(0);
    expect((navigation.args[1] as { timeout: number }).timeout).toBeLessThanOrEqual(15_000);

    expect(target.binding).not.toBe("");
    expect(target.sampler).toBeInstanceOf(FrameSampler);
    expect(target.input).toBeInstanceOf(BrowserInputDriver);
    const [first, second] = await Promise.all([target.sampler.captureFresh(), target.sampler.captureFresh()]);
    expect(fake.stats.maxActiveScreenshots).toBe(1);
    expect(first.id).not.toBe(second.id);
    expect(first.binding).toBe(target.binding);
    expect(saved[0]).toBe(first);
    expect(saved[1]).toBe(second);
    await target.input.dispatch({ kind: "key", key: "ArrowRight", durationMs: 1 }, first, new AbortController().signal);
    expect(fake.calls).toEqual(expect.arrayContaining([
      { method: "keyboard.down", args: ["ArrowRight"] },
      { method: "keyboard.up", args: ["ArrowRight"] },
    ]));
    await target.input.dispatch({ kind: "pointer", x: 822, y: 994, button: "left", durationMs: 1 }, first, new AbortController().signal);
    expect(fake.calls).toEqual(expect.arrayContaining([
      { method: "mouse.move", args: [822, 994] },
      { method: "mouse.down", args: [{ button: "left" }] },
      { method: "mouse.up", args: [{ button: "left" }] },
    ]));

    await Promise.all([target.close(), target.close()]);
    expect(fake.stats.contextCloses).toBe(1);
    expect(fake.stats.browserCloses).toBe(1);
  });

  test("opens a seeded visual target without requiring a fixture label", async () => {
    installBrowserDouble({
      screenshot: async () => readFile(new URL("./fixtures/visual-agent/grid-lab-seed1.png", import.meta.url)),
    });
    const target = await openGridLabScreenTarget({ url: "http://127.0.0.1:4317", fixture: "duplicate-reward" });
    await target.close();
  });

  test("captures page errors without reading page state", async () => {
    const fake = installBrowserDouble();
    const target = await openGridLabScreenTarget({ url: "http://127.0.0.1:4317", fixture: "normal" });
    fake.emitPageError("PAGE_FAILURE");
    expect(target.pageErrors()).toEqual(["PAGE_FAILURE"]);
    await target.close();
  });

  test("passes through an explicit browser channel and headless setting", async () => {
    const fake = installBrowserDouble();
    const target = await openGridLabScreenTarget({
      url: "http://127.0.0.1:4317", fixture: "normal", browserChannel: "chromium", headless: false,
    });
    expect(fake.calls.find(call => call.method === "launch")?.args[0]).toEqual(expect.objectContaining({ channel: "chromium", headless: false }));
    await target.close();
  });

  test("rejects screenshots whose decoded dimensions do not match the calibrated viewport", async () => {
    const fake = installBrowserDouble({ screenshot: async () => Buffer.from(encodePng(2, 1)) });
    await expect(openGridLabScreenTarget({ url: "http://127.0.0.1:4317", fixture: "blocked-route" })).rejects.toThrow("FRAME_LAYOUT_MISMATCH");
    expect(fake.stats.contextCloses).toBe(1);
    expect(fake.stats.browserCloses).toBe(1);
  });

  test("closing the target cancels an in-flight screenshot", async () => {
    let rejectScreenshot: ((error: Error) => void) | undefined;
    const fake = installBrowserDouble({
      screenshot: call => call <= 4
        ? readFile(new URL("./fixtures/visual-agent/normal.png", import.meta.url))
        : new Promise<Buffer>((_resolve, reject) => { rejectScreenshot = reject; }),
      onContextClose: () => rejectScreenshot?.(new Error("TARGET_CLOSED")),
    });
    const target = await openGridLabScreenTarget({ url: "http://127.0.0.1:4317", fixture: "normal" });
    const capture = target.sampler.captureFresh();
    await vi.waitFor(() => expect(fake.stats.activeScreenshots).toBe(1));
    await target.close();
    await expect(capture).rejects.toThrow("TARGET_CLOSED");
  });

  test("cleans up the browser when navigation fails", async () => {
    const fake = installBrowserDouble();
    const original = playwright.launch.getMockImplementation()!;
    playwright.launch.mockImplementation(async options => {
      const browser = await original(options) as { newContext: () => Promise<{ newPage: () => Promise<{ goto: () => Promise<void> }> }> };
      const context = await browser.newContext();
      const opened = await context.newPage();
      opened.goto = async () => { throw new Error("NAVIGATION_FAILED"); };
      return browser;
    });
    await expect(openGridLabScreenTarget({ url: "http://127.0.0.1:4317", fixture: "normal" })).rejects.toThrow("NAVIGATION_FAILED");
    expect(fake.stats.contextCloses).toBe(1);
    expect(fake.stats.browserCloses).toBe(1);
  });
});
