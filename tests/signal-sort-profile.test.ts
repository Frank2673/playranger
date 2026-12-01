import { describe, expect, test } from "vitest";
import type { SceneReading, VisualFrame } from "../packages/protocol/src/index.ts";
import type { RgbaImage } from "../packages/runner/src/visual-agent/png.ts";
import { readSignalSortFrame, SIGNAL_SORT_PROFILE } from "../packages/runner/src/visual-agent/signal-sort-perception.ts";
import { SIGNAL_SORT_GAME_PROFILE, evaluateSignalSort } from "../packages/runner/src/visual-agent/signal-sort-profile.ts";

const COLORS = {
  paper: [240, 247, 244, 255], ink: [21, 40, 46, 255], white: [255, 255, 255, 255],
  blue: [27, 76, 120, 255], red: [154, 57, 42, 255], green: [44, 122, 75, 255],
  amber: [201, 148, 50, 255], inactive: [215, 226, 221, 255],
} as const;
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

type Color = readonly [number, number, number, number];
function rect(image: RgbaImage, x: number, y: number, width: number, height: number, color: Color): void {
  for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) {
    const at = ((y + dy) * image.width + x + dx) * 4;
    image.data.set(color, at);
  }
}
function digits(image: RgbaImage, value: string, x: number, y: number): void {
  let cursor = x;
  for (const char of value) {
    const glyph = GLYPHS[char];
    if (!glyph) { cursor += 70; continue; }
    glyph.forEach((row, gy) => [...row].forEach((bit, gx) => {
      if (bit === "1") rect(image, cursor + gx * 10, y + gy * 10, 10, 10, COLORS.ink);
    }));
    cursor += 70;
  }
}
function sceneImage(options: { signal?: "blue" | "red"; round?: number; coins?: number; tick?: number; resolved?: boolean; selected?: "blue" | "red" | null } = {}): RgbaImage {
  const signal = options.signal ?? "blue";
  const selected = options.selected ?? null;
  const image: RgbaImage = { width: 1440, height: 1050, data: new Uint8Array(1440 * 1050 * 4) };
  rect(image, 0, 0, 1440, 1050, COLORS.paper);
  rect(image, 120, 180, 360, 260, COLORS.ink);
  rect(image, 128, 188, 344, 244, COLORS[signal]);
  rect(image, 680, 160, 180, 170, COLORS.white);
  rect(image, 980, 160, 180, 170, COLORS.white);
  rect(image, 80, 480, 220, 160, COLORS.white);
  digits(image, String(options.round ?? 1), 730, 210);
  digits(image, String(options.coins ?? 0), 1030, 210);
  digits(image, String(options.tick ?? 0), 120, 520);
  rect(image, 720, 430, 240, 70, options.resolved ? COLORS.green : COLORS.amber);
  rect(image, 235, 600, 50, 50, selected === "blue" ? COLORS.blue : COLORS.inactive);
  rect(image, 595, 600, 50, 50, selected === "red" ? COLORS.red : COLORS.inactive);
  rect(image, 220, 680, 280, 80, COLORS.white);
  rect(image, 580, 680, 280, 80, COLORS.white);
  rect(image, 940, 680, 280, 80, COLORS.white);
  return image;
}
function frame(image = sceneImage()): VisualFrame {
  return { id: "frame-1", binding: "signal-sort-browser", capturedAtMs: 1000, width: 1440, height: 1050, sha256: "a".repeat(64), png: new Uint8Array([1]) };
}
function reading(overrides: Partial<SceneReading> = {}): SceneReading {
  return {
    sceneId: "signal-sort", binding: "signal-sort-test", frameId: "frame-1", capturedAtMs: 1000,
    ready: true, confidence: .95, player: null, tick: 0, coins: 0, hasKey: null,
    controls: { "select-blue": { x: 360, y: 720 }, "select-red": { x: 720, y: 720 }, submit: { x: 1080, y: 720 } },
    fixture: null, anomalies: [], round: 1, signal: "blue", selected: null, resolved: false, ...overrides,
  };
}
const memory = { recent: () => [] };

describe("Signal Sort blind Profile", () => {
  test("registers a deterministic seeded Profile without exposing fixture labels", () => {
    expect(SIGNAL_SORT_GAME_PROFILE.id).toBe("signal-sort");
    expect(SIGNAL_SORT_GAME_PROFILE.fixtures).toEqual(["normal", "duplicate-submit"]);
    expect(SIGNAL_SORT_GAME_PROFILE.seedPlan(7, "normal")).toEqual(SIGNAL_SORT_GAME_PROFILE.seedPlan(7, "normal"));
    expect(SIGNAL_SORT_GAME_PROFILE.seedPlan(7, "normal").layoutSha256).not.toBe(SIGNAL_SORT_GAME_PROFILE.seedPlan(8, "normal").layoutSha256);
    expect(() => SIGNAL_SORT_GAME_PROFILE.seedPlan(0, "normal")).toThrow("VISUAL_SEED_INVALID");
    expect(() => SIGNAL_SORT_GAME_PROFILE.seedPlan(1, "duplicate-reward")).toThrow("VISUAL_FIXTURE_INVALID");
  });

  test("reads signal, round, coins, tick, selection, and resolution from calibrated pixels", () => {
    const result = readSignalSortFrame(frame(), sceneImage({ signal: "red", round: 3, coins: 12, tick: 9, resolved: true, selected: "red" }));
    expect(result).toMatchObject({
      sceneId: "signal-sort", ready: true, round: 3, coins: 12, tick: 9,
      signal: "red", selected: "red", resolved: true, fixture: null,
    });
    expect(result.controls).not.toHaveProperty("restart");
  });

  test("keeps occluded swatch or status evidence unknown instead of guessing", () => {
    const swatch = sceneImage();
    rect(swatch, 128, 188, 344, 244, COLORS.paper);
    const hiddenSignal = readSignalSortFrame(frame(), swatch);
    expect(hiddenSignal.ready).toBe(false);
    expect(hiddenSignal.signal).toBeNull();
    expect(hiddenSignal.anomalies).toContain("SIGNAL_SWATCH_UNKNOWN");

    const status = sceneImage();
    rect(status, 720, 430, 240, 70, COLORS.paper);
    const hiddenStatus = readSignalSortFrame(frame(), status);
    expect(hiddenStatus.ready).toBe(false);
    expect(hiddenStatus.resolved).toBeNull();
    expect(hiddenStatus.anomalies).toContain("RESOLUTION_STATUS_UNKNOWN");
  });

  test("plans the visible three-round normal route within twelve actions", async () => {
    const planner = SIGNAL_SORT_GAME_PROFILE.createRulePlanner();
    let scene = reading();
    let actions = 0;
    let plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 360, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, selected: "blue", tick: 1, frameId: "frame-2" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 1080, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, resolved: true, coins: 1, tick: 2, frameId: "frame-3" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action?.kind).toBe("pointer");
    scene = { ...scene, round: 2, signal: "red", selected: null, resolved: false, coins: 1, tick: 3, frameId: "frame-4" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 720, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, selected: "red", tick: 4, frameId: "frame-5" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 1080, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, resolved: true, coins: 2, tick: 5, frameId: "frame-6" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action?.kind).toBe("pointer");
    scene = { ...scene, round: 3, signal: "blue", selected: null, resolved: false, coins: 2, tick: 6, frameId: "frame-7" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 360, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, selected: "blue", tick: 7, frameId: "frame-8" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 1080, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, resolved: true, coins: 3, tick: 8, frameId: "frame-9" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.action).toEqual({ kind: "pointer", x: 1080, y: 720, button: "left", durationMs: 80 });
    scene = { ...scene, tick: 9, coins: 3, frameId: "frame-10" }; actions++;
    plan = await planner.plan(scene, memory);
    expect(plan.complete).toBe(true);
    expect(actions).toBe(9);
  });

  test("reports a duplicated final submit instead of passing it", async () => {
    const planner = SIGNAL_SORT_GAME_PROFILE.createRulePlanner();
    let scene = reading({ round: 3, signal: "blue", selected: "blue", resolved: true, coins: 3, tick: 8 });
    const first = await planner.plan(scene, memory);
    expect(first.action?.kind).toBe("pointer");
    const repeated = await planner.plan({ ...scene, coins: 4, tick: 9, frameId: "frame-2" }, memory);
    expect(repeated.complete).toBe(false);
    expect(repeated.reason).toContain("DUPLICATE_SUBMIT_REWARDED");
  });

  test("authorizes only visible selection and submit controls", () => {
    expect(SIGNAL_SORT_GAME_PROFILE.authorizeAction({ kind: "pointer", x: 350, y: 725, button: "left", durationMs: 80 }, reading())).toEqual({
      action: { kind: "pointer", x: 360, y: 720, button: "left", durationMs: 80 }, controlId: "select-blue",
    });
    expect(() => SIGNAL_SORT_GAME_PROFILE.authorizeAction({ kind: "pointer", x: 720, y: 860, button: "left", durationMs: 80 }, reading())).toThrow("UNKNOWN_VISUAL_CONTROL");
    expect(() => SIGNAL_SORT_GAME_PROFILE.authorizeAction({ kind: "pointer", x: 1080, y: 720, button: "right", durationMs: 80 }, reading())).toThrow("ILLEGAL_VISUAL_ACTION");
  });

  test("passes normal screen evidence and fails duplicated submit evidence", () => {
    const normal = [
      reading({ tick: 0 }), reading({ tick: 1, selected: "blue", frameId: "f2", capturedAtMs: 1100 }),
      reading({ tick: 2, selected: "blue", resolved: true, coins: 1, frameId: "f3", capturedAtMs: 1200 }),
      reading({ tick: 3, round: 2, signal: "red", coins: 1, frameId: "f4", capturedAtMs: 1300 }),
      reading({ tick: 4, round: 2, signal: "red", selected: "red", coins: 1, frameId: "f5", capturedAtMs: 1400 }),
      reading({ tick: 5, round: 2, signal: "red", selected: "red", resolved: true, coins: 2, frameId: "f6", capturedAtMs: 1500 }),
      reading({ tick: 6, round: 3, signal: "blue", coins: 2, frameId: "f7", capturedAtMs: 1600 }),
      reading({ tick: 7, round: 3, signal: "blue", selected: "blue", coins: 2, frameId: "f8", capturedAtMs: 1700 }),
      reading({ tick: 8, round: 3, signal: "blue", selected: "blue", resolved: true, coins: 3, frameId: "f9", capturedAtMs: 1800 }),
      reading({ tick: 9, round: 3, signal: "blue", selected: "blue", resolved: true, coins: 3, frameId: "f10", capturedAtMs: 1900 }),
    ];
    expect(evaluateSignalSort(normal).status).toBe("passed");
    const defective = normal.map(item => item.frameId === "f10" ? { ...item, coins: 4 } : item);
    const result = evaluateSignalSort(defective);
    expect(result.status).toBe("failed");
    expect(result.checks.find(check => check.status === "fail")?.detail).toContain("DUPLICATE_SUBMIT_REWARDED");
  });

  test("uses the documented calibrated viewport and visible limitations", () => {
    expect(SIGNAL_SORT_PROFILE.viewport).toEqual({ width: 1440, height: 1050 });
    expect(SIGNAL_SORT_GAME_PROFILE.limitations.join(" ")).toContain("1440x1050");
  });
});
