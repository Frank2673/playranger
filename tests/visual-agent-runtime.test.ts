import { describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VisualFrame } from "../packages/protocol/src/index.ts";
import { GRID_LAB_PROFILE } from "../packages/runner/src/visual-agent/grid-lab-perception.ts";
import { GRID_LAB_GAME_PROFILE } from "../packages/runner/src/visual-agent/grid-lab-profile.ts";
import type { GameProfile } from "../packages/runner/src/visual-agent/profile.ts";
import { GridLabRulePlanner, type VisualPlanner } from "../packages/runner/src/visual-agent/planner.ts";
import {
  runVisualAgent,
  runVisualEpisode,
  type VisualProgressUpdate,
  type VisualRuntimeTarget,
} from "../packages/runner/src/visual-agent/runtime.ts";
import type { StructuredProvider } from "../packages/runner/src/visual-agent/model-policy.ts";
import { decodePng } from "../packages/runner/src/visual-agent/png.ts";

const NORMAL_FIXTURE_IMAGE = decodePng(new Uint8Array(await readFile(
  new URL("./fixtures/visual-agent/normal.png", import.meta.url),
)));

const GLYPHS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
};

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
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array<ArrayBuffer> {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Uint8Array.from(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]));
}
function pixel(im: Uint8Array, x: number, y: number, color: number[]): void {
  if (x < 0 || y < 0 || x >= 1440 || y >= 1050) return;
  im.set(color, (y * 1440 + x) * 4);
}
function rect(im: Uint8Array, x: number, y: number, width: number, height: number, color: number[]): void {
  for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) pixel(im, x + dx, y + dy, color);
}
function text(im: Uint8Array, value: string, x: number, y: number, scale = 2): void {
  let cursor = x;
  for (const char of value) {
    GLYPHS[char]?.forEach((row, dy) => [...row].forEach((bit, dx) => {
      if (bit === "1") rect(im, cursor + dx * scale, y + dy * scale, scale, scale, [30, 50, 40, 255]);
    }));
    cursor += 6 * scale;
  }
}
function pngFor(player: { x: number; y: number }, tick: number, coins: number, hasKey: boolean): Uint8Array<ArrayBuffer> {
  const im = new Uint8Array(1440 * 1050 * 4).fill(255);
  const fixture = GRID_LAB_PROFILE.scenarioRect;
  for (let y = 0; y < fixture.height; y++) for (let x = 0; x < fixture.width; x++) {
    const source = ((fixture.y + y) * NORMAL_FIXTURE_IMAGE.width + fixture.x + x) * 4;
    const target = ((fixture.y + y) * 1440 + fixture.x + x) * 4;
    im.set(NORMAL_FIXTURE_IMAGE.data.subarray(source, source + 4), target);
  }
  text(im, String(tick), GRID_LAB_PROFILE.tickRect.x + 1, GRID_LAB_PROFILE.tickRect.y + 1);
  text(im, String(coins), GRID_LAB_PROFILE.coinsRect.x + 2, GRID_LAB_PROFILE.coinsRect.y + 2, 3);
  const at = GRID_LAB_PROFILE.worldToCell(player.x, player.y);
  rect(im, Math.round(at.x) - 8, Math.round(at.y) - 12, 16, 12, [32, 63, 55, 255]);
  rect(im, Math.round(at.x) - 6, Math.round(at.y) - 8, 4, 3, [196, 245, 124, 255]);
  rect(im, Math.round(at.x) + 2, Math.round(at.y) - 8, 4, 3, [196, 245, 124, 255]);
  if (!hasKey) {
    const key = GRID_LAB_PROFILE.worldToCell(6, 2);
    rect(im, Math.round(key.x) - 5, Math.round(key.y) - 5, 10, 10, [198, 146, 55, 255]);
  }
  const chest = GRID_LAB_PROFILE.worldToCell(6, 4);
  rect(im, Math.round(chest.x) - 15, Math.round(chest.y) - 15, 30, 30, [174, 113, 65, 255]);
  const exit = GRID_LAB_PROFILE.worldToCell(7, 3);
  rect(im, Math.round(exit.x) - 23, Math.round(exit.y) - 25, 46, 50, [hasKey ? 70 : 145, hasKey ? 122 : 170, hasKey ? 103 : 152, 255]);
  rect(im, Math.round(exit.x) - 14, Math.round(exit.y) - 16, 28, 34, [217, 239, 210, 255]);
  return encodePng(1440, 1050, im);
}

interface State { player: { x: number; y: number }; tick: number; coins: number; hasKey: boolean }
const NORMAL: State[] = [
  { player: { x: 1, y: 3 }, tick: 0, coins: 0, hasKey: false },
  { player: { x: 2, y: 3 }, tick: 1, coins: 0, hasKey: false },
  { player: { x: 3, y: 3 }, tick: 2, coins: 0, hasKey: false },
  { player: { x: 4, y: 3 }, tick: 3, coins: 0, hasKey: false },
  { player: { x: 5, y: 3 }, tick: 4, coins: 0, hasKey: false },
  { player: { x: 6, y: 3 }, tick: 5, coins: 0, hasKey: false },
  { player: { x: 6, y: 2 }, tick: 6, coins: 0, hasKey: true },
  { player: { x: 6, y: 3 }, tick: 7, coins: 0, hasKey: true },
  { player: { x: 6, y: 3 }, tick: 8, coins: 15, hasKey: true },
  { player: { x: 6, y: 3 }, tick: 9, coins: 15, hasKey: true },
];

function targetFor(states: State[], clock: { now: number }): VisualRuntimeTarget {
  let index = 0;
  const frames: VisualFrame[] = states.map((state, sequence) => ({
    id: `frame-${sequence}`, binding: "test-grid", capturedAtMs: 0,
    width: 1440, height: 1050, sha256: createHash("sha256").update(pngFor(state.player, state.tick, state.coins, state.hasKey)).digest("hex"), png: pngFor(state.player, state.tick, state.coins, state.hasKey),
  }));
  return {
    binding: "test-grid",
    sampler: {
      captureFresh: async () => {
        const frame = frames[Math.min(index++, frames.length - 1)]!;
        clock.now += 250;
        return { ...frame, capturedAtMs: clock.now };
      },
      assertFresh: (frame, now = frame.capturedAtMs) => {
        if (now - frame.capturedAtMs > 750) throw new Error("FRAME_STALE");
      },
    },
    input: { dispatch: vi.fn(async () => undefined) },
    close: vi.fn(async () => undefined),
  };
}

function wallClockTargetFor(states: State[]): VisualRuntimeTarget {
  let index = 0;
  const frames: VisualFrame[] = states.map((state, sequence) => ({
    id: `frame-${sequence}`, binding: "test-grid", capturedAtMs: 0,
    width: 1440, height: 1050, sha256: createHash("sha256").update(pngFor(state.player, state.tick, state.coins, state.hasKey)).digest("hex"), png: pngFor(state.player, state.tick, state.coins, state.hasKey),
  }));
  return {
    binding: "test-grid",
    sampler: {
      captureFresh: async () => ({ ...frames[Math.min(index++, frames.length - 1)]!, capturedAtMs: Date.now() }),
      assertFresh: (frame, now = frame.capturedAtMs) => {
        if (now - frame.capturedAtMs > 750) throw new Error("FRAME_STALE");
      },
    },
    input: { dispatch: vi.fn(async () => undefined) },
    close: vi.fn(async () => undefined),
  };
}

describe("visual runtime", () => {
  test("returns STOPPED for an already cancelled run", async () => {
    const controller = new AbortController(); controller.abort();
    const target = targetFor(NORMAL, { now: 1000 });
    const result = await runVisualAgent({ target, signal: controller.signal, timeoutMs: 5000 });
    expect(result.report.status).toBe("STOPPED");
    expect(result.exitCode).toBe(3);
    expect(target.input.dispatch).not.toHaveBeenCalled();
  });

  test("completes the calibrated normal route and emits a PASS report", async () => {
    const clock = { now: 1_000 };
    const target = targetFor(NORMAL, clock);
    const result = await runVisualAgent({ target, now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status, `${result.report.reason}\n${JSON.stringify(result.readings.map(({ player, tick, coins, hasKey, anomalies }) => ({ player, tick, coins, hasKey, anomalies })))}`).toBe("PASS");
    expect(result.exitCode).toBe(0);
    expect(result.report.actions).toBe(9);
    expect(result.report.checks.some(check => check.id === "repeat-reward" && check.status === "pass")).toBe(true);
    expect(target.close).toHaveBeenCalledOnce();
  });

  test("defers actions when wall-clock frames arrive faster than the input rate limit", async () => {
    const target = wallClockTargetFor(NORMAL);
    const result = await runVisualAgent({ target, now: Date.now, timeoutMs: 15_000 });
    expect(result.report.status, result.report.reason).toBe("PASS");
    expect(result.report.actions).toBe(9);
    expect(target.input.dispatch).toHaveBeenCalledTimes(9);
  });

  test("does not accept a lost second interaction as proof of no repeat reward", async () => {
    const states = structuredClone(NORMAL);
    states.at(-1)!.tick = states.at(-2)!.tick;
    const clock = { now: 1000 };
    const result = await runVisualAgent({ target: targetFor(states, clock), now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status, result.report.reason).toBe("STOPPED");
    expect(result.report.actions).toBeGreaterThanOrEqual(9);
  });

  test("verifies no repeat reward when the first visible reward is 10", async () => {
    const states = structuredClone(NORMAL);
    states.at(-2)!.coins = 10;
    states.at(-1)!.coins = 10;
    const clock = { now: 1000 };
    const result = await runVisualAgent({ target: targetFor(states, clock), now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status, result.report.reason).toBe("PASS");
    expect(result.report.actions).toBe(9);
  });

  test("reports repeated reward as a visual assertion failure", async () => {
    const states = structuredClone(NORMAL);
    states.at(-1)!.coins = 30;
    const clock = { now: 1000 };
    const result = await runVisualAgent({ target: targetFor(states, clock), now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status, result.report.reason).toBe("FAIL");
    expect(result.exitCode).toBe(1);
    expect(result.report.reason).toContain("REWARD_REPEATED");
  });

  test("does not invent success for a blocked route", async () => {
    const clock = { now: 1000 };
    const target = targetFor([NORMAL[0]!], clock);
    const provider: StructuredProvider = {
      structured: async <T>() => ({
        subgoalId: "acquire-key", action: null, reason: "BLOCKED_ROUTE: visual route is obstructed", complete: false,
      }) as T,
    };
    const result = await runVisualAgent({ target, provider: "model", modelProvider: provider, fixture: "blocked-route", now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status, result.report.reason).toBe("INCONCLUSIVE");
    expect(result.exitCode).toBe(2);
    expect(result.report.actions).toBe(0);
    expect(result.report.reason).toContain("BLOCKED_ROUTE");
  });

  test("rejects stale evidence before authorizing input", async () => {
    const target = targetFor([NORMAL[0]!], { now: 1000 });
    target.sampler.assertFresh = () => { throw new Error("FRAME_STALE"); };
    const result = await runVisualAgent({ target, timeoutMs: 5000 });
    expect(result.report.status).toBe("INCONCLUSIVE");
    expect(result.report.actions).toBe(0);
    expect(target.input.dispatch).not.toHaveBeenCalled();
  });

  test("never falls back to the baseline when a model provider fails", async () => {
    const clock = { now: 1000 };
    const target = targetFor(NORMAL, clock);
    const provider: StructuredProvider = { structured: async <T>(): Promise<T> => { throw new Error("MODEL_OFFLINE"); } };
    const result = await runVisualAgent({ target, provider: "model", modelProvider: provider, now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status).toBe("INCONCLUSIVE");
    expect(result.report.actions).toBe(0);
    expect(result.report.modelCalls).toBe(1);
  });

  test("writes an INCONCLUSIVE report when model mode has no provider", async () => {
    const clock = { now: 1000 };
    const target = targetFor(NORMAL, clock);
    const evidence = {
      frame: vi.fn(async () => undefined),
      action: vi.fn(async () => undefined),
      writeReport: vi.fn(async () => undefined),
      finalize: vi.fn(async () => undefined),
    };
    const result = await runVisualAgent({ target, evidence, provider: "model", now: () => clock.now, timeoutMs: 5000 });
    expect(result.report.status).toBe("INCONCLUSIVE");
    expect(result.report.reason).toContain("MODEL_PROVIDER_UNAVAILABLE");
    expect(result.report.actions).toBe(0);
    expect(target.input.dispatch).not.toHaveBeenCalled();
    expect(evidence.writeReport).toHaveBeenCalledWith(result.report);
    expect(evidence.finalize).toHaveBeenCalledOnce();
  });
});

describe("profile runtime and authorization", () => {
  async function runOptions(target: VisualRuntimeTarget) {
    const outputDir = await mkdtemp(join(tmpdir(), "playranger-profile-runtime-"));
    return {
      runId: "profile-run-1",
      outputDir,
      profile: {
        ...GRID_LAB_GAME_PROFILE,
        openTarget: async () => target,
      } satisfies GameProfile,
      seedPlan: GRID_LAB_GAME_PROFILE.seedPlan(1, "normal"),
      arm: "baseline" as const,
      maxActions: 24,
      maxFrames: 200,
      timeoutMs: 5000,
      now: () => 1000,
    };
  }

  test("authorizes visible controls, snaps pointers, and rejects unknown or non-adjacent interactions", () => {
    const reading = {
      sceneId: "grid-lab", binding: "test-grid", frameId: "frame-1", capturedAtMs: 1000,
      ready: true, confidence: .95, player: { x: 6, y: 3 }, tick: 0, coins: 0, hasKey: true,
      controls: { interact: { x: 822, y: 994 } },
      landmarks: { key: null, chest: { x: 6, y: 4 }, exit: { x: 7, y: 3 } },
      fixture: null, anomalies: [],
    };
    expect(GRID_LAB_GAME_PROFILE.authorizeAction(
      { kind: "pointer", x: 830, y: 990, button: "left", durationMs: 80 }, reading,
    )).toEqual({ action: { kind: "pointer", x: 822, y: 994, button: "left", durationMs: 80 }, controlId: "interact" });
    expect(() => GRID_LAB_GAME_PROFILE.authorizeAction(
      { kind: "pointer", x: 10, y: 10, button: "left", durationMs: 80 }, reading,
    )).toThrow("UNKNOWN_VISUAL_CONTROL");
    expect(() => GRID_LAB_GAME_PROFILE.authorizeAction(
      { kind: "pointer", x: 822, y: 994, button: "left", durationMs: 80 },
      { ...reading, player: { x: 1, y: 3 } },
    )).toThrow("INTERACT_TARGET_NOT_ADJACENT");
  });

  test("runs a Profile episode, passes the fresh frame, and persists normalized action evidence", async () => {
    const clock = { now: 1000 };
    const target = targetFor(NORMAL, clock);
    const options = await runOptions(target);
    options.now = () => clock.now;
    let plannedFrame: VisualFrame | undefined;
    const plannedFrames: VisualFrame[] = [];
    const delegate = new GridLabRulePlanner();
    const planner: VisualPlanner = {
      plan: async (reading, memory, signal, frame) => {
        plannedFrame = frame;
        if (frame) plannedFrames.push(frame);
        return delegate.plan(reading, memory, signal);
      },
    };
    const updates: VisualProgressUpdate[] = [];
    try {
      const report = await runVisualEpisode({ ...options, planner, onProgress: update => updates.push(update) });
      expect(report.status, report.reason).toBe("PASS");
      expect(report.gameId).toBe("grid-lab");
      expect(report.seed).toBe(1);
      expect(report.arm).toBe("baseline");
      expect(report.attempts).toBe(9);
      expect(report.illegalActions).toBe(0);
      expect(plannedFrame?.id).toBe("frame-9");
      expect(plannedFrames.map(frame => frame.id)).toEqual(NORMAL.map((_, index) => `frame-${index}`));
      expect(updates.some(update => update.phase === "planning" && update.frame?.id === "frame-0")).toBe(true);
      expect(updates.some(update => update.phase === "acting" && update.authorizedAction?.controlId === "interact")).toBe(true);
      expect(updates.at(-1)?.phase).toBe("finished");
      const actions = (await readFile(join(options.outputDir, "actions.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
      expect(actions).toHaveLength(9);
      expect(actions.at(-1)).toMatchObject({
        controlId: "interact",
        rawAction: { kind: "pointer", x: 822, y: 994 },
        authorizedAction: { kind: "pointer", x: 822, y: 994 },
      });
      expect(target.close).toHaveBeenCalledOnce();
    } finally {
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });

  test("defers valid actions when fresh frames arrive faster than the input rate limit", async () => {
    const target = wallClockTargetFor(NORMAL);
    const options = await runOptions(target);
    try {
      const report = await runVisualEpisode({ ...options, now: Date.now, timeoutMs: 15_000 });
      expect(report.status, report.reason).toBe("PASS");
      expect(report.attempts).toBe(9);
      expect(report.illegalActions).toBe(0);
      expect(target.input.dispatch).toHaveBeenCalledTimes(9);
    } finally {
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });

  test("counts and stops an illegal action without dispatching it", async () => {
    const target = targetFor([NORMAL[0]!], { now: 1000 });
    const options = await runOptions(target);
    const planner: VisualPlanner = {
      plan: async () => ({
        subgoalId: "acquire-key",
        action: { kind: "pointer", x: 5, y: 5, button: "left", durationMs: 80 },
        reason: "unsafe pointer", complete: false,
      }),
    };
    try {
      const report = await runVisualEpisode({ ...options, planner });
      expect(report.status).toBe("INCONCLUSIVE");
      expect(report.reason).toContain("ILLEGAL_VISUAL_ACTION");
      expect(report.attempts).toBe(1);
      expect(report.illegalActions).toBe(1);
      expect(report.actions).toBe(0);
      expect(target.input.dispatch).not.toHaveBeenCalled();
      const actions = await readFile(join(options.outputDir, "actions.jsonl"), "utf8");
      expect(actions).toContain("ILLEGAL_VISUAL_ACTION");
      expect(actions).toContain("UNKNOWN_VISUAL_CONTROL");
    } finally {
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });

  test("rejects Signal Sort restart through the Profile boundary", async () => {
    const profile: GameProfile = {
      ...GRID_LAB_GAME_PROFILE,
      id: "signal-sort",
      authorizeAction: () => { throw new Error("ILLEGAL_VISUAL_ACTION: restart is not an Agent control"); },
    };
    expect(() => profile.authorizeAction(
      { kind: "pointer", x: 822, y: 994, button: "left", durationMs: 80 },
      { ...NORMAL[0]!, sceneId: "signal-sort", controls: { restart: { x: 100, y: 100 } } } as never,
    )).toThrow("restart is not an Agent control");
  });

  test("returns INCONCLUSIVE on provider failure without invoking a rule planner", async () => {
    const target = targetFor([NORMAL[0]!], { now: 1000 });
    const options = await runOptions(target);
    const rulePlanner = vi.spyOn(GRID_LAB_GAME_PROFILE, "createRulePlanner");
    const planner: VisualPlanner = { plan: async () => { throw new Error("MODEL_PROVIDER_FAILURE: offline"); } };
    try {
      const report = await runVisualEpisode({ ...options, arm: "vlm", planner });
      expect(report.status).toBe("INCONCLUSIVE");
      expect(report.reason).toContain("MODEL_PROVIDER_FAILURE");
      expect(report.modelCalls).toBe(0);
      expect(rulePlanner).not.toHaveBeenCalled();
      expect(target.input.dispatch).not.toHaveBeenCalled();
    } finally {
      rulePlanner.mockRestore();
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });

  test("records a failure audit when a provider throws without reporting one", async () => {
    const target = targetFor([NORMAL[0]!], { now: 1000 });
    const options = await runOptions(target);
    const modelProvider: StructuredProvider = {
      provider: { mode: "local-model", model: "vision-test" },
      structured: async <T>(): Promise<T> => { throw new Error("MODEL_OFFLINE"); },
    };
    try {
      const report = await runVisualEpisode({ ...options, arm: "vlm", modelProvider });
      expect(report.status).toBe("INCONCLUSIVE");
      expect(report.reason).toContain("MODEL_PROVIDER_FAILURE");
      expect(report.modelCalls).toBe(1);
      expect(report.modelUsage).toMatchObject({ calls: 1, successes: 0, failures: 1 });
      const lines = (await readFile(join(options.outputDir, "model-calls.jsonl"), "utf8"))
        .trim().split("\n").map(line => JSON.parse(line));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        requestedModel: "vision-test",
        responseModel: null,
        status: "error",
        errorCode: "MODEL_OFFLINE",
        finishReason: null,
        usage: { promptTokens: null, completionTokens: null },
      });
      const manifest = JSON.parse(await readFile(join(options.outputDir, "manifest.json"), "utf8"));
      expect(manifest.files.some((file: { path: string }) => file.path === "model-calls.jsonl")).toBe(true);
    } finally {
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });

  test("records a success audit when a provider returns a plan without reporting one", async () => {
    const target = targetFor([NORMAL[0]!], { now: 1000 });
    const options = await runOptions(target);
    const modelProvider: StructuredProvider = {
      provider: { mode: "local-model", model: "vision-test" },
      structured: async <T>(): Promise<T> => ({
        subgoalId: "acquire-key",
        action: null,
        reason: "INSUFFICIENT_VISUAL_EVIDENCE: provider declined without an audit",
        complete: false,
      }) as T,
    };
    try {
      const report = await runVisualEpisode({ ...options, arm: "vlm", modelProvider });
      expect(report.modelCalls).toBeGreaterThanOrEqual(1);
      const lines = (await readFile(join(options.outputDir, "model-calls.jsonl"), "utf8"))
        .trim().split("\n").map(line => JSON.parse(line));
      expect(lines.length).toBe(report.modelCalls);
      expect(lines[0]).toMatchObject({
        requestedModel: "vision-test", status: "success", errorCode: null,
      });
    } finally {
      await rm(options.outputDir, { recursive: true, force: true });
    }
  });
});
