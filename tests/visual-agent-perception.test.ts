import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { deflateSync } from "node:zlib";
import { decodePng, type RgbaImage } from "../packages/runner/src/visual-agent/png.ts";
import { FrameSampler } from "../packages/runner/src/visual-agent/frame-source.ts";
import { recognizeDigits, signatureOf } from "../packages/runner/src/visual-agent/ocr.ts";
import { GRID_LAB_PROFILE, readGridLabFrame } from "../packages/runner/src/visual-agent/grid-lab-perception.ts";
import type { VisualFrame } from "../packages/protocol/src/index.ts";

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
function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}
function image(width = 1440, height = 1050): RgbaImage {
  const data = new Uint8Array(width * height * 4).fill(255);
  return { width, height, data };
}
function pixel(im: RgbaImage, x: number, y: number, color: [number, number, number, number]): void {
  if (x < 0 || y < 0 || x >= im.width || y >= im.height) return;
  const at = (y * im.width + x) * 4;
  im.data.set(color, at);
}
function rect(im: RgbaImage, x: number, y: number, width: number, height: number, color: [number, number, number, number]): void {
  for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) pixel(im, x + dx, y + dy, color);
}
function text(im: RgbaImage, value: string, x: number, y: number, scale = 3, color: [number, number, number, number] = [30, 50, 40, 255]): void {
  let cursor = x;
  for (const char of value) {
    const glyph = GLYPHS[char];
    if (!glyph) { cursor += 6 * scale; continue; }
    glyph.forEach((row, dy) => [...row].forEach((bit, dx) => { if (bit === "1") rect(im, cursor + dx * scale, y + dy * scale, scale, scale, color); }));
    cursor += 6 * scale;
  }
}
function frame(png = new Uint8Array([1])): VisualFrame {
  return { id: "frame-1", binding: "grid-lab-browser", capturedAtMs: 1000, width: 1440, height: 1050, sha256: "a".repeat(64), png };
}

describe("visual perception", () => {
  test("decodes non-interlaced RGBA PNG and rejects malformed input", () => {
    const im = image(2, 1); pixel(im, 0, 0, [255, 0, 0, 255]); pixel(im, 1, 0, [0, 255, 0, 128]);
    expect(decodePng(encodePng(2, 1, im.data))).toEqual(im);
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow("PNG_INVALID");
  });

  test("serializes frame capture and supports fast sampling", async () => {
    let active = 0; let maxActive = 0; let calls = 0;
    const sampler = new FrameSampler({
      binding: "test", capture: async () => {
        active++; maxActive = Math.max(maxActive, active); calls++;
        await new Promise(resolve => setTimeout(resolve, 15));
        active--; return { png: new Uint8Array([calls]), width: 100, height: 100 };
      },
    });
    const [first, second] = await Promise.all([sampler.captureFresh(), sampler.captureFresh()]);
    expect(maxActive).toBe(1);
    expect(calls).toBe(2);
    expect(first.id).not.toBe(second.id);
    expect(() => sampler.assertFresh({ ...first, capturedAtMs: 0 }, 100, 50)).toThrow("FRAME_STALE");
    const fast = new FrameSampler({ binding: "fast", capture: async () => ({ png: new Uint8Array([1]), width: 10, height: 10 }), hz: 20, fastHz: 40 });
    await fast.captureFresh();
    await fast.captureFresh(undefined, true);
  });

  test("recognizes synthetic digits with bounded confidence and tokens", () => {
    const im = image(120, 40); text(im, "015", 5, 5, 3);
    const result = recognizeDigits(im, { x: 0, y: 0, width: 120, height: 40 });
    expect(result.text).toBe("015");
    expect(result.confidence).toBeGreaterThan(.8);
    expect(result.tokens).toHaveLength(3);
    expect(recognizeDigits(image(120, 40), { x: 0, y: 0, width: 120, height: 40 }).text).toBe("");
  });

  test("creates stable binary signatures for calibrated OCR templates", () => {
    const im = image(4, 2); rect(im, 0, 0, 2, 2, [0, 0, 0, 255]);
    expect(signatureOf(im, { x: 0, y: 0, width: 4, height: 2 }, 190)).toBe(signatureOf(im, { x: 0, y: 0, width: 4, height: 2 }, 190));
    expect(signatureOf(im, { x: 0, y: 0, width: 4, height: 2 }, 190)).toMatch(/^[a-f0-9]{64}$/);
  });

  test("reads player, key, tick and coins from pixels without DOM or bridge data", () => {
    const im = image();
    const p = GRID_LAB_PROFILE;
    text(im, "009", p.tickRect.x + 1, p.tickRect.y + 1, 2);
    text(im, "15", p.coinsRect.x + 2, p.coinsRect.y + 2, 3);
    const key = p.worldToCell(6, 2);
    rect(im, Math.round(key.x) - 5, Math.round(key.y) - 5, 10, 10, [198, 146, 55, 255]);
    const player = p.worldToCell(1, 3);
    rect(im, Math.round(player.x) - 8, Math.round(player.y) - 12, 16, 12, [32, 63, 55, 255]);
    rect(im, Math.round(player.x) - 6, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    rect(im, Math.round(player.x) + 2, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    const reading = readGridLabFrame(frame(), im);
    expect(reading.ready).toBe(true);
    expect(reading.tick).toBe(9);
    expect(reading.coins).toBe(15);
    expect(reading.player).toEqual({ x: 1, y: 3 });
    expect(reading.hasKey).toBe(false);
    expect(reading.controls.interact).toEqual(p.controls.interact);
  });

  test("recognizes the calibrated three-digit tick after the second interaction", () => {
    const im = image();
    const p = GRID_LAB_PROFILE;
    const tick = [
      "01100011010000000000000000",
      "00100010010000000000000000",
      "00100010110000000000000000",
      "00100011000000000000000000",
      "00100010010000000000000000",
      "01111001110000000000000000",
    ];
    tick.forEach((row, dy) => [...row].forEach((bit, dx) => {
      if (bit === "1") pixel(im, p.tickRect.x + dx, p.tickRect.y + 8 + dy, [120, 138, 123, 255]);
    }));
    text(im, "15", p.coinsRect.x + 2, p.coinsRect.y + 2, 3);
    const player = p.worldToCell(6, 4);
    rect(im, Math.round(player.x) - 8, Math.round(player.y) - 12, 16, 12, [32, 63, 55, 255]);
    rect(im, Math.round(player.x) - 6, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    rect(im, Math.round(player.x) + 2, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);

    const reading = readGridLabFrame(frame(), im, {
      ...p,
      fixtureSignatures: { normal: signatureOf(im, p.scenarioRect) },
    });
    expect(reading.ready).toBe(true);
    expect(reading.tick).toBe(10);
    expect(reading.coins).toBe(15);
    expect(reading.player).toEqual({ x: 6, y: 4 });
    expect(reading.hasKey).toBe(true);
    expect(reading.anomalies).toEqual([]);
  });

  test("reads dynamic landmarks and walls from pixels in blind visual mode", () => {
    const im = image();
    const p = GRID_LAB_PROFILE;
    text(im, "0", p.tickRect.x + 1, p.tickRect.y + 1, 2);
    text(im, "0", p.coinsRect.x + 2, p.coinsRect.y + 2, 3);
    const player = p.worldToCell(2, 1);
    rect(im, Math.round(player.x) - 8, Math.round(player.y) - 12, 16, 12, [32, 63, 55, 255]);
    rect(im, Math.round(player.x) - 6, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    rect(im, Math.round(player.x) + 2, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    const key = p.worldToCell(5, 4);
    rect(im, Math.round(key.x) - 5, Math.round(key.y) - 5, 10, 10, [198, 146, 55, 255]);
    const chest = p.worldToCell(7, 5);
    rect(im, Math.round(chest.x) - 15, Math.round(chest.y) - 15, 30, 30, [174, 113, 65, 255]);
    text(im, "+15", Math.round(chest.x) - 12, Math.round(chest.y) + 18, 1, [72, 99, 79, 255]);
    const exit = p.worldToCell(1, 5);
    rect(im, Math.round(exit.x) - 14, Math.round(exit.y) - 16, 28, 34, [217, 239, 210, 255]);
    for (const cell of [{ x: 3, y: 1 }, { x: 3, y: 2 }]) {
      const wall = p.worldToCell(cell.x, cell.y);
      rect(im, Math.round(wall.x) - 25, Math.round(wall.y) - 30, 50, 39, [169, 191, 169, 255]);
    }
    const reading = readGridLabFrame(frame(), im, p, { visual: true });
    expect(reading).toMatchObject({
      ready: true, fixture: null, player: { x: 2, y:1 }, hasKey: false,
      landmarks: { key: { x: 5, y: 4 }, chest: { x: 7, y: 5 }, exit: { x: 1, y: 5 } },
      walls: [{ x: 3, y: 1 }, { x: 3, y: 2 }],
    });
    expect(reading.anomalies).not.toContain("FIXTURE_UNRECOGNIZED");
    expect(JSON.stringify(reading)).not.toMatch(/seed|layoutSha256|profileVersion/);
  });

  test("uses the visible unlocked exit as positive key-acquisition evidence", () => {
    const im = image();
    const p = GRID_LAB_PROFILE;
    text(im, "0", p.tickRect.x + 1, p.tickRect.y + 1, 2);
    text(im, "0", p.coinsRect.x + 2, p.coinsRect.y + 2, 3);
    const player = p.worldToCell(2, 1);
    rect(im, Math.round(player.x) - 8, Math.round(player.y) - 12, 16, 12, [32, 63, 55, 255]);
    rect(im, Math.round(player.x) - 6, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    rect(im, Math.round(player.x) + 2, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    const exit = p.worldToCell(1, 5);
    rect(im, Math.round(exit.x) - 14, Math.round(exit.y) - 16, 28, 34, [217, 239, 210, 255]);
    rect(im, Math.round(exit.x) - 23, Math.round(exit.y) - 25, 46, 50, [70, 122, 103, 255]);
    rect(im, Math.round(exit.x) - 14, Math.round(exit.y) - 16, 28, 34, [217, 239, 210, 255]);
    const chest = p.worldToCell(7, 5);
    rect(im, Math.round(chest.x) - 15, Math.round(chest.y) - 15, 30, 30, [174, 113, 65, 255]);
    const reading = readGridLabFrame(frame(), im, p, { visual: true });
    expect(reading.hasKey).toBe(true);
    expect(reading.landmarks?.key).toBeNull();
    expect(reading.anomalies).not.toContain("KEY_OCCLUDED");
  });

  test("keeps missing or occluded dynamic landmarks unknown with anomalies", () => {
    const im = image();
    const p = GRID_LAB_PROFILE;
    text(im, "0", p.tickRect.x + 1, p.tickRect.y + 1, 2);
    text(im, "0", p.coinsRect.x + 2, p.coinsRect.y + 2, 3);
    const player = p.worldToCell(2, 1);
    rect(im, Math.round(player.x) - 8, Math.round(player.y) - 12, 16, 12, [32, 63, 55, 255]);
    rect(im, Math.round(player.x) - 6, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    rect(im, Math.round(player.x) + 2, Math.round(player.y) - 8, 4, 3, [196, 245, 124, 255]);
    const reading = readGridLabFrame(frame(), im, p, { visual: true });
    expect(reading.landmarks).toEqual({ key: null, chest: null, exit: null });
    expect(reading.walls).toEqual([]);
    expect(reading.hasKey).toBeNull();
    expect(reading.anomalies).toEqual(expect.arrayContaining(["KEY_OCCLUDED", "CHEST_OCCLUDED", "EXIT_OCCLUDED"]));
  });

  test("reads the real seeded browser screenshot without sprite color false positives", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/grid-lab-seed1.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png), GRID_LAB_PROFILE, { visual: true });
    expect(reading).toMatchObject({
      ready: true,
      fixture: null,
      player: { x: 1, y: 3 },
      hasKey: false,
      landmarks: {
        key: { x: 4, y: 3 },
        chest: { x: 7, y: 2 },
        exit: { x: 6, y: 1 },
      },
      walls: [{ x: 3, y: 0 }, { x: 8, y: 2 }, { x: 6, y: 3 }],
    });
    expect(reading.anomalies).toEqual([]);
  });

  test("keeps the opened chest as the active landmark after its reward label disappears", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/grid-lab-seed1-opened.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png), GRID_LAB_PROFILE, { visual: true });
    expect(reading).toMatchObject({
      ready: true,
      player: { x: 6, y: 2 },
      tick: 7,
      coins: 15,
      hasKey: true,
      landmarks: {
        key: null,
        chest: { x: 7, y: 2 },
        exit: { x: 6, y: 1 },
      },
    });
    expect(reading.anomalies).toEqual([]);
  });

  test("reads the real three-digit tick after a longer seeded route", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/grid-lab-seed2-tick11.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png), GRID_LAB_PROFILE, { visual: true });
    expect(reading).toMatchObject({
      ready: true,
      player: { x: 7, y: 0 },
      tick: 11,
      coins: 15,
      hasKey: true,
      landmarks: { chest: { x: 8, y: 0 } },
    });
    expect(reading.anomalies).toEqual([]);
  });

  test("reads the real tick 014 after the first seeded reward", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/grid-lab-seed6-tick14.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png), GRID_LAB_PROFILE, { visual: true });
    expect(reading).toMatchObject({
      ready: true,
      player: { x: 3, y: 1 },
      tick: 14,
      coins: 15,
      hasKey: true,
      landmarks: { chest: { x: 4, y: 1 } },
    });
    expect(reading.anomalies).toEqual([]);
  });

  test("reads the real reward 10 and keeps the opened chest active", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/grid-lab-seed11-reward10.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png), GRID_LAB_PROFILE, { visual: true });
    expect(reading).toMatchObject({
      ready: true,
      player: { x: 2, y: 4 },
      tick: 9,
      coins: 10,
      hasKey: true,
      landmarks: { chest: { x: 1, y: 4 } },
    });
    expect(reading.anomalies).toEqual([]);
  });

  test("keeps the legacy fixed screenshot compatible", async () => {
    const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/normal.png", import.meta.url)));
    const reading = readGridLabFrame(frame(png), decodePng(png));
    expect(reading.ready).toBe(true);
    expect(reading.player).toEqual({ x: 1, y: 3 });
    expect(reading.landmarks?.key).toEqual({ x: 6, y: 2 });
    expect(reading.landmarks?.chest).toEqual({ x: 6, y: 4 });
    expect(reading.anomalies).toEqual([]);
  });

  test("returns inconclusive readings for blank or wrong-layout frames", () => {
    const reading = readGridLabFrame(frame(), image());
    expect(reading.ready).toBe(false);
    expect(reading.tick).toBeNull();
    expect(reading.coins).toBeNull();
    expect(reading.player).toBeNull();
    expect(reading.hasKey).toBeNull();
    expect(reading.anomalies).toContain("LAYOUT_MISMATCH");
  });
});
