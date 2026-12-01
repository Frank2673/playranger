import { createHash } from "node:crypto";
import type { SceneReading, VisualFrame } from "../../../protocol/src/visual-agent.ts";
import type { RgbaImage } from "./png.ts";
import { recognizeDigits, signatureOf, type Rect } from "./ocr.ts";

export interface GridLabProfile {
  viewport: { width: number; height: number };
  worldRect: Rect;
  origin: { x: number; y: number };
  tile: number;
  columns: number;
  rows: number;
  tickRect: Rect;
  coinsRect: Rect;
  scenarioRect: Rect;
  controls: Record<string, { x: number; y: number }>;
  keyCell: { x: number; y: number };
  worldToCell(x: number, y: number): { x: number; y: number };
  fixtureSignatures: Record<string, string>;
  tickSignatures: Record<string, string>;
  coinSignatures: Record<string, string>;
  rewardSignatures: Record<string, string>;
}

export const GRID_LAB_PROFILE: GridLabProfile = {
  viewport: { width: 1440, height: 1050 },
  worldRect: { x: 145.90625, y: 390, width: 672, height: 528 },
  origin: { x: 48, y: 40 },
  tile: 64,
  columns: 9,
  rows: 7,
  tickRect: { x: 834, y: 338, width: 26, height: 20 },
  coinsRect: { x: 114, y: 932, width: 51, height: 28 },
  scenarioRect: { x: 108, y: 196, width: 222, height: 24 },
  controls: { interact: { x: 822, y: 994 } },
  keyCell: { x: 6, y: 2 },
  worldToCell(x: number, y: number): { x: number; y: number } {
    return pointInWorld(this, x, y);
  },
  fixtureSignatures: {
    normal: "839b56698a8848263671ab247ec95a7207dc2d9286444054b6ac21a028385fb4",
    "duplicate-reward": "6286ee6eafab8e0cbadcab678d40ec3728d719b14d611d89d3525cf5dee528d6",
    "blocked-route": "9aa0c0e25a68311cdc81e87a2ea5459c624e039313b9f1b61bd219b459605cdd",
  },
  tickSignatures: {
    "0": "2ec591a85f84459810a669c0eb6eb272b8da1af0cb6c45567c1dc1d9b35ebc68",
    "1": "463463e1867a07d37564b934fde6d05cf6a246b402a85a857b13a52cd5758c23",
    "2": "854a08ee37936afa928a370269ffdbc327fa544ba6e45f8da183e756a1c19d15",
    "3": "286a5c56b213c0acfda4ea7638f4f45b1d0e35d49608635ba8bfd98440cae7f7",
    "4": "d08dc4e18d618bbd21049822d7eda09ddbe21b0ed5e3429f5f2d055da83b3f3b",
    "5": "6b6ff329490af92986c66ad4fd39a11e829259397fdf8f09f3137d22fb6aa3e3",
    "6": "13681218c145f2a6ce0b90e5dc5d7bafd5830f4cd22e401fccb0b5a562ec927d",
    "7": "a0efed0fbfac8dc7288df817192de73ace0648ebfe07fbebad8a737d125d0145",
    "8": "8fbe3751c87a2ad3d8c278ea9b0a26b93f094d2217f4bb4b1f88793eedcb2d3b",
    "9": "4e053bbffeba421f1f9d2b4aa8d45e2aa22e3d46b492eae43c4bbc2de974ad9f",
    "10": "719cbe67e3be3b0bbfd6d196af9c47841ccfab0504855292f6e90cbce16ca92b",
    "11": "b83a10292b59fe6fce61f5b64c7b3e38172079545d213254ff4c5caf03dfe3a3",
    "12": "97d211cddc2d6de4db133c647e7c23fc283cbf9b3c035071e79f8af9e085251c",
    "13": "0eb226705d6b86997f56141dafff5ff6d4b9578fe606027f55f1d99510b494d8",
    "14": "929d3a6f3052229b07972f57b5a115f8fad218f5bf365c1feb49595055723270",
    "15": "2d47f0ac6daa656d99bd7536614e62978b20b49723112156c9265b877d2bba0f",
    "16": "c33cf935395b44f4935f70ec713352a400f6e9491302642dad4de1c65fae2b48",
    "17": "7ac5489fc4ca2cc4cafb9400e4a93f87086340ef1c8261cc10c388b0499fd935",
    "18": "98f4ca5284b2f5f6bb74a69e72fa3d2306b3edf9ab0c479b069afb8077132437",
    "19": "7e264d57f0172d02597b4424c291f6b7839340d762a91c8e5d8789e207eed4b0",
    "20": "1f21cda7d2a075f26cb8a06839c6cb8bdc2f40201affb5636be68bc13cba9104",
    "21": "ded1c83da7e0b5236fe162d56064953117c575e6146b82c3116c995d705def6a",
    "22": "0e673d113df974f728eb666ddd4b1cc16d119074c0a3a61bdbd18bd69f8de4fd",
    "23": "32e59f7293e1c28c639bda3b468972c8e92b0b9acc06b1513e9948da88eab4c2",
    "24": "8376c0b5a48bed792443efa580495a4a5c9e222cce877a2ce645261977480efb",
    "25": "db7dc83e9cf7e0b2c3cbdaf9eccfd6c7d77ab3e5e045e5d4a94abc8c3aa21a49",
    "26": "433094c67e36c8f69383262cff705e1e79bca5dccda32a764663746e4b32901e",
    "27": "f937cd8663b17da7a07ff2392630801852deb3be5deeea1610acaed61a8ca1fb",
    "28": "0770d3334a9103df83dfc344793b023ceb4c44b18eee127e7d639bc2e22797e7",
    "29": "57f6ecd9457ed1cf4d0f6c121701e4b2788d55d803581bc5abdda5e168eca9de",
    "30": "33e7656e1b8d459c2fd0a3c548c22eb4b756a59f302d65fa3ca795ddbffd4f55",
  },
  coinSignatures: {
    "0": "397e8344790761bdb90da2640c8bdea9ceb75f360e61f087d5c731afc31119a3",
    "10": "42d0c5c50c337ba3c94fd177bbabeb28d5efe40917e4e565ab1271cb0e511b03",
    "15": "0264ae127a4599df35382f69d64711a13a1b124924fa668eb541536e83130c5e",
    "30": "002f28ad9e318df78eae223bbe377896f50c784d459b96bcff07beea3d66623a",
  },
  rewardSignatures: {
    "10": "847775c91a1c5f651dd1869987d605e76bc60d741b88532d9f4f5589856e457b",
    "15": "ba663a6670fa8705ef14e9d93eb1c74af05a0d6b450c2be35e29ee903daf71c2",
  },
};

function pointInWorld(profile: GridLabProfile, x: number, y: number): { x: number; y: number } {
  return {
    x: profile.worldRect.x + profile.origin.x + x * profile.tile + profile.tile / 2,
    y: profile.worldRect.y + profile.origin.y + y * profile.tile + 30,
  };
}

function nearColor(image: RgbaImage, x: number, y: number, color: readonly number[], tolerance: number): boolean {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return false;
  const at = (y * image.width + x) * 4;
  return Math.abs(image.data[at]! - color[0]!) <= tolerance
    && Math.abs(image.data[at + 1]! - color[1]!) <= tolerance
    && Math.abs(image.data[at + 2]! - color[2]!) <= tolerance
    && image.data[at + 3]! > 0;
}

function countColor(image: RgbaImage, center: { x: number; y: number }, radius: number, color: readonly number[], tolerance: number): number {
  let count = 0;
  for (let y = Math.floor(center.y - radius); y <= Math.ceil(center.y + radius); y++) {
    for (let x = Math.floor(center.x - radius); x <= Math.ceil(center.x + radius); x++) {
      if (nearColor(image, x, y, color, tolerance)) count++;
    }
  }
  return count;
}

function findPlayer(image: RgbaImage, profile: GridLabProfile): { cell: { x: number; y: number } | null; confidence: number } {
  let best: { x: number; y: number; score: number } | null = null;
  for (let y = 0; y < profile.rows; y++) {
    for (let x = 0; x < profile.columns; x++) {
      const point = pointInWorld(profile, x, y);
      const lime = countColor(image, { x: point.x, y: point.y - 6 }, 25, [196, 245, 124], 28);
      const dark = countColor(image, { x: point.x, y: point.y - 6 }, 24, [32, 63, 55], 24);
      const score = lime * 3 + Math.min(dark, 240);
      if (lime >= 5 && dark >= 12 && (!best || score > best.score)) best = { x, y, score };
    }
  }
  if (!best) return { cell: null, confidence: 0 };
  return { cell: { x: best.x, y: best.y }, confidence: Math.min(.99, .75 + Math.min(best.score, 200) / 800) };
}

function readCalibratedNumber(
  image: RgbaImage,
  rect: Rect,
  signatures: Record<string, string>,
  fallbackRect: Rect = rect,
  minConfidence = .8,
  normalizeText: (text: string) => string = text => text,
): { value: number | null; confidence: number } {
  const signature = signatureOf(image, rect);
  for (const [text, expected] of Object.entries(signatures)) if (signature === expected) return { value: Number(text), confidence: .99 };
  const ocr = recognizeDigits(image, fallbackRect);
  const text = normalizeText(ocr.text);
  if (!text || ocr.confidence < minConfidence || text.length > 4) return { value: null, confidence: 0 };
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? { value, confidence: ocr.confidence } : { value: null, confidence: 0 };
}

export function readGridLabFrame(
  frame: VisualFrame,
  image: RgbaImage,
  profile: GridLabProfile = GRID_LAB_PROFILE,
  options: { visual?: boolean } = {},
): SceneReading {
  const anomalies: string[] = [];
  const controls = profile.controls;
  const base = {
    sceneId: "grid-lab", binding: frame.binding, frameId: frame.id, capturedAtMs: frame.capturedAtMs,
    player: null, tick: null, coins: null, hasKey: null, fixture: null, controls,
  } satisfies Omit<SceneReading, "ready" | "confidence" | "anomalies">;
  if (image.width !== profile.viewport.width || image.height !== profile.viewport.height
    || frame.width !== image.width || frame.height !== image.height) {
    return { ...base, ready: false, confidence: 0, anomalies: ["LAYOUT_MISMATCH"] };
  }

  const player = findPlayer(image, profile);
  const tick = readCalibratedNumber(
    image,
    profile.tickRect,
    profile.tickSignatures,
    { x: profile.tickRect.x - 34, y: profile.tickRect.y - 13, width: 120, height: 40 },
    .7,
    text => text.length === 3 && text.startsWith("1") ? `0${text.slice(1)}` : text,
  );
  const coins = readCalibratedNumber(
    image,
    profile.coinsRect,
    profile.coinSignatures,
    profile.coinsRect,
  );
  const visual = options.visual === true;
  const fixtureSignature = signatureOf(image, profile.scenarioRect);
  const fixture = visual ? null : (Object.entries(profile.fixtureSignatures).find(([, signature]) => signature === fixtureSignature)?.[0] ?? null) as SceneReading["fixture"];
  const landmarks: { key: { x: number; y: number } | null; chest: { x: number; y: number } | null; exit: { x: number; y: number } | null } = {
    key: null, chest: null, exit: null,
  };
  const walls: Array<{ x: number; y: number }> = [];
  const chests: Array<{ cell: { x: number; y: number }; rewardVisible: boolean; opened: boolean }> = [];
  let exitUnlocked = false;
  let exitLocked = false;
  for (let y = 0; y < profile.rows; y++) {
    for (let x = 0; x < profile.columns; x++) {
      const point = pointInWorld(profile, x, y);
      if (countColor(image, point, 24, [198, 146, 55], 6) >= 5 && !landmarks.key) landmarks.key = { x, y };
      const exitPixels = countColor(image, point, 24, [217, 239, 210], 2);
      if (exitPixels >= 20 && !landmarks.exit) {
        landmarks.exit = { x, y };
        exitUnlocked = countColor(image, point, 24, [70, 122, 103], 3) >= 80;
        exitLocked = countColor(image, point, 24, [145, 170, 152], 3) >= 80;
      }
      if (countColor(image, point, 24, [169, 191, 169], 2) >= 80) walls.push({ x, y });
      const unopenedPixels = countColor(image, point, 26, [174, 113, 65], 18);
      const openedPixels = countColor(image, point, 26, [192, 164, 129], 8);
      if (unopenedPixels >= 40 || openedPixels >= 40) {
        const reward = recognizeDigits(image, {
          x: Math.round(point.x) - 18, y: Math.round(point.y) + 17, width: 36, height: 14,
        });
        const rewardSignature = signatureOf(image, {
          x: Math.round(point.x) - 20, y: Math.round(point.y) + 21, width: 40, height: 12,
        });
        chests.push({
          cell: { x, y },
          opened: openedPixels >= 40,
          rewardVisible: profile.rewardSignatures["15"] === rewardSignature
            || (["5", "15", "45"].includes(reward.text) && reward.confidence >= .7),
        });
      }
    }
  }
  if (chests.length === 1) landmarks.chest = chests[0]!.cell;
  else landmarks.chest = chests.find(chest => chest.rewardVisible)?.cell
    ?? chests.find(chest => chest.opened)?.cell ?? null;
  const ready = player.cell !== null && tick.value !== null;
  const hasKey = ready
    ? (visual
      ? (exitUnlocked ? true : exitLocked || landmarks.key ? false : null)
      : !landmarks.key)
    : null;
  if (!ready) anomalies.push("LAYOUT_MISMATCH");
  if (!player.cell) anomalies.push("TARGET_LOST");
  if (tick.value === null) anomalies.push("TICK_UNREADABLE");
  if (coins.value === null) anomalies.push("COINS_UNREADABLE");
  if (!visual && !fixture) anomalies.push("FIXTURE_UNRECOGNIZED");
  if (visual) {
    if (!landmarks.key && hasKey !== true) anomalies.push("KEY_OCCLUDED");
    if (!landmarks.chest) anomalies.push("CHEST_OCCLUDED");
    if (!landmarks.exit) anomalies.push("EXIT_OCCLUDED");
  }
  const confidence = ready ? Math.min(player.confidence, tick.confidence, coins.confidence || .8) : 0;
  return {
    ...base,
    ready,
    confidence,
    player: ready ? player.cell : null,
    tick: ready ? tick.value : null,
    coins: ready ? coins.value : null,
    hasKey,
    landmarks,
    walls,
    fixture,
    anomalies,
  };
}

export function gridLabFrameFingerprint(reading: SceneReading): string {
  return createHash("sha256").update(JSON.stringify({
    player: reading.player, tick: reading.tick, coins: reading.coins, hasKey: reading.hasKey, fixture: reading.fixture,
  })).digest("hex");
}
