import { createHash } from "node:crypto";
import type { OcrToken } from "../../../protocol/src/visual-agent.ts";
import type { RgbaImage } from "./png.ts";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const GLYPHS: Record<string, readonly string[]> = {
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

const UI_GLYPHS: Record<string, readonly string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
};

function normalizedTemplates(glyphs: Record<string, readonly string[]>): Array<[string, string[]]> {
  return Object.entries(glyphs).map(([digit, glyph]) => {
    const glyphWidth = Math.max(...glyph.map(row => row.length));
    let minX = glyphWidth; let maxX = -1;
    for (const row of glyph) for (let x = 0; x < row.length; x++) if (row[x] === "1") {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    }
    const width = maxX - minX + 1;
    return [digit, Array.from({ length: 7 }, (_, y) => {
      const row = glyph[Math.min(glyph.length - 1, Math.floor(y * glyph.length / 7))]!;
      return Array.from({ length: 5 }, (_, x) => {
        const sampleX = Math.min(width - 1, Math.floor(x * width / 5));
        return row[minX + sampleX];
      }).join("");
    })];
  });
}

const NORMALIZED_GLYPHS = normalizedTemplates(GLYPHS);
const NORMALIZED_UI_GLYPHS = normalizedTemplates(UI_GLYPHS);

function validateRect(image: RgbaImage, rect: Rect): void {
  if (!Number.isInteger(rect.x) || !Number.isInteger(rect.y)
    || !Number.isInteger(rect.width) || !Number.isInteger(rect.height)
    || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
    || rect.x + rect.width > image.width || rect.y + rect.height > image.height) {
    throw new Error("OCR_REGION_INVALID");
  }
}

function foreground(image: RgbaImage, x: number, y: number, threshold: number): boolean {
  const at = (y * image.width + x) * 4;
  if (image.data[at + 3] === 0) return false;
  const luminance = (image.data[at]! * 299 + image.data[at + 1]! * 587 + image.data[at + 2]! * 114) / 1000;
  return luminance < threshold;
}

export function signatureOf(image: RgbaImage, rect: Rect, threshold = 190): string {
  validateRect(image, rect);
  const bits = new Uint8Array(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) {
      bits[y * rect.width + x] = foreground(image, rect.x + x, rect.y + y, threshold) ? 1 : 0;
    }
  }
  return createHash("sha256").update(bits).digest("hex");
}

interface Component {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

function components(image: RgbaImage, rect: Rect, threshold: number): Component[] {
  const width = rect.width;
  const visited = new Uint8Array(width * rect.height);
  const result: Component[] = [];
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (visited[start] || !foreground(image, rect.x + x, rect.y + y, threshold)) continue;
      const stack = [start];
      visited[start] = 1;
      let minX = x; let maxX = x; let minY = y; let maxY = y; let count = 0;
      while (stack.length) {
        const index = stack.pop()!;
        const cx = index % width;
        const cy = Math.floor(index / width);
        count++;
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx; const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= rect.height) continue;
            const next = ny * width + nx;
            if (visited[next] || !foreground(image, rect.x + nx, rect.y + ny, threshold)) continue;
            visited[next] = 1;
            stack.push(next);
          }
        }
      }
      if (count >= 4) result.push({ minX, minY, maxX, maxY, count });
    }
  }
  return result.sort((a, b) => a.minX - b.minX).slice(0, 32);
}

function normalizeGlyph(image: RgbaImage, rect: Rect, component: Component, threshold: number): string[] {
  const width = component.maxX - component.minX + 1;
  const height = component.maxY - component.minY + 1;
  return Array.from({ length: 7 }, (_, gy) => {
    const y0 = component.minY + Math.floor(gy * height / 7);
    const y1 = component.minY + Math.max(Math.floor((gy + 1) * height / 7), Math.floor(gy * height / 7) + 1);
    return Array.from({ length: 5 }, (_, gx) => {
      const x0 = component.minX + Math.floor(gx * width / 5);
      const x1 = component.minX + Math.max(Math.floor((gx + 1) * width / 5), Math.floor(gx * width / 5) + 1);
      let filled = 0; let total = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        total++;
        if (foreground(image, rect.x + x, rect.y + y, threshold)) filled++;
      }
      return filled * 2 >= total ? "1" : "0";
    }).join("");
  });
}

export function recognizeDigits(image: RgbaImage, rect: Rect, threshold = 190): {
  text: string;
  confidence: number;
  tokens: OcrToken[];
} {
  validateRect(image, rect);
  const tokens: OcrToken[] = [];
  for (const component of components(image, rect, threshold)) {
    const width = component.maxX - component.minX + 1;
    const height = component.maxY - component.minY + 1;
    if (height < 5 || width > height * 1.4 || height > rect.height * 1.2) continue;
    const glyph = normalizeGlyph(image, rect, component, threshold);
    let bestDigit = ""; let bestMismatch = Infinity;
    for (const [digit, template] of [...NORMALIZED_GLYPHS, ...NORMALIZED_UI_GLYPHS]) {
      let mismatch = 0;
      for (let y = 0; y < 7; y++) for (let x = 0; x < 5; x++) {
        if (glyph[y]![x] !== template[y]![x]) mismatch++;
      }
      if (mismatch < bestMismatch) { bestMismatch = mismatch; bestDigit = digit; }
    }
    const confidence = Math.max(0, 1 - bestMismatch / 35);
    if (!bestDigit || confidence < 0.72) continue;
    tokens.push({
      text: bestDigit,
      confidence,
      rect: { x: rect.x + component.minX, y: rect.y + component.minY, width, height },
    });
  }
  return {
    text: tokens.map(token => token.text).join(""),
    confidence: tokens.length ? Math.min(...tokens.map(token => token.confidence)) : 0,
    tokens,
  };
}
