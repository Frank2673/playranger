import type { SceneReading, VisualFrame } from "../../../protocol/src/visual-agent.ts";
import { recognizeDigits } from "./ocr.ts";
import type { RgbaImage } from "./png.ts";

export const SIGNAL_SORT_PROFILE = {
  viewport: { width: 1440, height: 1050 },
  controls: {
    "select-blue": { x: 360, y: 720 },
    "select-red": { x: 720, y: 720 },
    submit: { x: 1080, y: 720 },
  },
} as const;

const COLORS = {
  blue: [27, 76, 120], red: [154, 57, 42], green: [44, 122, 75], amber: [201, 148, 50],
} as const;

function countColor(image: RgbaImage, x: number, y: number, width: number, height: number, color: readonly [number, number, number], tolerance = 10): number {
  let count = 0;
  for (let py = y; py < y + height; py++) for (let px = x; px < x + width; px++) {
    const at = (py * image.width + px) * 4;
    if (Math.abs(image.data[at]! - color[0]) <= tolerance
      && Math.abs(image.data[at + 1]! - color[1]) <= tolerance
      && Math.abs(image.data[at + 2]! - color[2]) <= tolerance) count++;
  }
  return count;
}

function dominantSignal(image: RgbaImage): "blue" | "red" | null {
  const total = 344 * 244;
  const blue = countColor(image, 128, 188, 344, 244, COLORS.blue);
  const red = countColor(image, 128, 188, 344, 244, COLORS.red);
  if (blue >= total * .8 && red < total * .1) return "blue";
  if (red >= total * .8 && blue < total * .1) return "red";
  return null;
}

function resolution(image: RgbaImage): boolean | null {
  const total = 240 * 70;
  const green = countColor(image, 720, 430, 240, 70, COLORS.green);
  const amber = countColor(image, 720, 430, 240, 70, COLORS.amber);
  if (green >= total * .8 && amber < total * .1) return true;
  if (amber >= total * .8 && green < total * .1) return false;
  return null;
}

function selection(image: RgbaImage): "blue" | "red" | null {
  const blue = countColor(image, 235, 600, 50, 50, COLORS.blue) >= 2000;
  const red = countColor(image, 595, 600, 50, 50, COLORS.red) >= 2000;
  if (blue === red) return null;
  return blue ? "blue" : "red";
}

function numberAt(image: RgbaImage, x: number, y: number, width: number, height: number): number | null {
  const result = recognizeDigits(image, { x, y, width, height });
  if (!/^\d+$/.test(result.text) || result.confidence < .72) return null;
  const value = Number(result.text);
  return Number.isSafeInteger(value) ? value : null;
}

export function readSignalSortFrame(frame: VisualFrame, image: RgbaImage): SceneReading {
  const anomalies: string[] = [];
  if (image.width !== SIGNAL_SORT_PROFILE.viewport.width || image.height !== SIGNAL_SORT_PROFILE.viewport.height) {
    throw new Error("FRAME_LAYOUT_MISMATCH");
  }
  const signal = dominantSignal(image);
  const resolved = resolution(image);
  const selected = selection(image);
  const round = numberAt(image, 730, 210, 70, 70);
  const coins = numberAt(image, 1030, 210, 140, 70);
  const tick = numberAt(image, 120, 520, 140, 70);
  if (signal === null) anomalies.push("SIGNAL_SWATCH_UNKNOWN");
  if (resolved === null) anomalies.push("RESOLUTION_STATUS_UNKNOWN");
  if (round === null || round < 1 || round > 3) anomalies.push("ROUND_VALUE_UNKNOWN");
  if (coins === null) anomalies.push("SCORE_VALUE_UNKNOWN");
  if (tick === null) anomalies.push("TICK_VALUE_UNKNOWN");
  const blueSelected = countColor(image, 235, 600, 50, 50, COLORS.blue) >= 2000;
  const redSelected = countColor(image, 595, 600, 50, 50, COLORS.red) >= 2000;
  if (blueSelected && redSelected) anomalies.push("SELECTION_CONFLICT");
  const ready = anomalies.length === 0;
  return {
    sceneId: "signal-sort", binding: frame.binding, frameId: frame.id, capturedAtMs: frame.capturedAtMs,
    ready, confidence: ready ? .96 : .35, player: null, tick, coins, hasKey: null,
    controls: { ...SIGNAL_SORT_PROFILE.controls }, fixture: null, anomalies,
    round, signal, selected, resolved,
  };
}
