import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { withinRoot } from "./artifact.ts";
import type { ReviewImage } from "./visual-review.ts";
import type { DesignContract } from "./design-contract.ts";

const FrameSchema = z.object({
  id: z.string().regex(/^[\w-]{1,80}$/), file: z.string().regex(/^[\w-]+\.png$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), elapsedMs: z.number().nonnegative(),
  action: z.string().max(100).nullable(),
}).strict();
export const VisualEvidenceSchema = z.object({
  version: z.literal("0.1"),
  source: z.enum(["live-browser-capture", "user-supplied-frames"]),
  capturedAt: z.string().max(80),
  viewport: z.object({ width: z.number().int().positive().max(3840), height: z.number().int().positive().max(2160) }).strict(),
  frames: z.array(FrameSchema).min(1).max(12),
  references: z.array(FrameSchema).max(4),
}).strict();
export const CaptureActionSchema = z.object({
  key: z.enum(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter", "e", "w", "a", "s", "d"]).nullable(),
  settleMs: z.number().int().min(0).max(5000),
}).strict();
export const CaptureActionsSchema = z.array(CaptureActionSchema).max(11);
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
export async function boundedJson(path: string, limit = 262144): Promise<unknown> {
  if ((await stat(path)).size > limit) throw new Error("JSON_INPUT_TOO_LARGE");
  return JSON.parse(await readFile(path, "utf8"));
}
export async function loadReviewImages(directory: string, contract: DesignContract): Promise<ReviewImage[]> {
  const manifestFile = await withinRoot(directory, "visual-evidence.json");
  const manifest = VisualEvidenceSchema.parse(await boundedJson(manifestFile));
  const images: ReviewImage[] = [];
  let totalBytes = 0;
  for (const [frames, role] of [[manifest.frames, "observation"], [manifest.references, "approved-reference"]] as const) {
    for (const frame of frames) {
      const path = await withinRoot(directory, frame.file);
      if ((await stat(path)).size > 4_000_000) throw new Error("VISUAL_IMAGE_TOO_LARGE");
      const data = await readFile(path);
      totalBytes += data.length;
      if (totalBytes > 16_000_000) throw new Error("VISUAL_TOTAL_TOO_LARGE");
      if (data.length < 24 || !data.subarray(0, 8).equals(pngSignature)
        || data.subarray(12, 16).toString("ascii") !== "IHDR"
        || data.readUInt32BE(16) < 1 || data.readUInt32BE(20) < 1
        || data.readUInt32BE(16) > 3840 || data.readUInt32BE(20) > 2160) throw new Error("VISUAL_PNG_INVALID");
      const sha256 = createHash("sha256").update(data).digest("hex");
      if (sha256 !== frame.sha256) throw new Error("VISUAL_HASH_MISMATCH");
      if (role === "approved-reference" && !contract.references.some(ref => ref.id === frame.id && ref.sha256 === sha256)) {
        throw new Error("VISUAL_REFERENCE_NOT_APPROVED");
      }
      images.push({ id: frame.id, sha256, role, dataUrl: `data:image/png;base64,${data.toString("base64")}` });
    }
  }
  return images;
}
/**
 * 查询参数可能携带凭据，因此默认一律拒绝。
 * 只有调用方显式给出键名白名单（巡检计划里的 `urlParams`）时，
 * 才允许该键出现在本机地址上；名单外的键、任何 hash 与任何凭据仍然拒绝。
 */
export function localGameUrl(value: string, allowedParams: readonly string[] = []): URL {
  const url = new URL(value);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("VISUAL_CAPTURE_REQUIRES_EXPLICIT_LOCAL_GAME_URL");
  }
  if (url.search) {
    const keys = [...url.searchParams.keys()];
    if (keys.length === 0 || keys.some(key => !allowedParams.includes(key))) {
      throw new Error("VISUAL_CAPTURE_QUERY_NOT_ALLOWED");
    }
  }
  return url;
}
export async function captureGame(
  runsRoot: string, inputUrl: string, rawActions: unknown = [], readySelector?: string,
): Promise<string> {
  const url = localGameUrl(inputUrl);
  const actions = CaptureActionsSchema.parse(rawActions);
  const directory = join(runsRoot, `visual-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  // 惰性加载：Playwright 属于 devDependency，全局安装包里通常没有；缺包时给明确错误码。
  let chromium: typeof import("@playwright/test").chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch {
    throw new Error("PLAYWRIGHT_NOT_INSTALLED");
  }
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYRANGER_BROWSER_CHANNEL });
  const frames: z.infer<typeof FrameSchema>[] = [];
  const started = Date.now();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: "block", acceptDownloads: false });
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const requested = new URL(route.request().url());
      return requested.origin === url.origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (readySelector) await page.locator(readySelector).waitFor({ state: "visible", timeout: 30000 });
    // 截图按真实时序记录；无 readySelector 时不声称游戏已加载完成。
    const shot = async (action: string | null) => {
      const id = `frame-${String(frames.length).padStart(3, "0")}`;
      const file = `${id}.png`;
      const data = await page.screenshot({ path: join(directory, file), timeout: 10000 });
      frames.push({ id, file, sha256: createHash("sha256").update(data).digest("hex"), elapsedMs: Date.now() - started, action });
    };
    await shot(null);
    for (const action of actions) {
      if (action.key !== null) await page.keyboard.press(action.key);
      await page.waitForTimeout(action.settleMs);
      await shot(action.key);
    }
    const evidence = VisualEvidenceSchema.parse({
      version: "0.1", source: "live-browser-capture", capturedAt: new Date().toISOString(),
      viewport: { width: 1280, height: 720 }, frames, references: [],
    });
    await writeFile(join(directory, "visual-evidence.json"), JSON.stringify(evidence, null, 2), { flag: "wx" });
    await writeFile(join(directory, "capture-notes.json"), JSON.stringify({
      modelCalled: false, screenshotCount: frames.length, readySelector: readySelector ?? null,
      interactions: actions, limitations: ["仅记录该地址和这些动作，不代表通关或完整覆盖。", "外部来源资源被阻止；如游戏依赖它们，截图可能受影响。", "截图采集不自动修改角色、地图、材质或玩法。"],
    }, null, 2), { flag: "wx" });
    return directory;
  } finally { await browser.close(); }
}
