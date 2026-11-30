import { createHash, randomUUID } from "node:crypto";
import type { Browser, BrowserContext } from "@playwright/test";
import type { EvidenceSink, VisualFrame } from "../../../protocol/src/visual-agent.ts";
import { FrameSampler, type FrameCapture, type FrameSourceOptions } from "./frame-source.ts";
import { GRID_LAB_PROFILE, readGridLabFrame } from "./grid-lab-perception.ts";
import { BrowserInputDriver, type PlaywrightPageLike } from "./input.ts";
import { screenshotPng } from "./page-capture.ts";
import { decodePng } from "./png.ts";

const BROWSER_TIMEOUT_MS = 30_000;
const NAVIGATION_TIMEOUT_MS = 15_000;
const MAX_CAPTURE_TIMEOUT_MS = 2000;
const FIXTURES = new Set(["normal", "duplicate-reward", "blocked-route"]);

export interface OpenGridLabScreenTargetOptions {
  url: string;
  fixture: "normal" | "duplicate-reward" | "blocked-route";
  browserChannel?: string;
  headless?: boolean;
  evidence?: EvidenceSink;
}

export interface GridLabScreenTarget {
  binding: string;
  sampler: FrameSampler;
  input: BrowserInputDriver;
  pageErrors(): string[];
  close(): Promise<void>;
}

class EvidenceFrameSampler extends FrameSampler {
  constructor(options: FrameSourceOptions, private readonly evidence?: EvidenceSink) {
    super(options);
  }

  override async captureFresh(timeoutMs = 2000, fast = false, signal?: AbortSignal): Promise<VisualFrame> {
    const frame = await super.captureFresh(timeoutMs, fast, signal);
    await this.evidence?.frame(frame);
    return frame;
  }
}

function fixtureUrl(url: string, fixture: OpenGridLabScreenTargetOptions["fixture"]): string {
  if (!FIXTURES.has(fixture)) throw new Error("VISUAL_FIXTURE_INVALID");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("VISUAL_TARGET_URL_INVALID");
  parsed.searchParams.set("visual", "1");
  parsed.searchParams.set("scenario", fixture);
  return parsed.toString();
}

function captureTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs)) return MAX_CAPTURE_TIMEOUT_MS;
  return Math.min(MAX_CAPTURE_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs)));
}

export interface ReadyGridLabFrameOptions {
  binding: string;
  capture(timeoutMs: number): Promise<FrameCapture>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export async function captureReadyGridLabFrame(options: ReadyGridLabFrameOptions): Promise<FrameCapture> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = now() + (options.timeoutMs ?? BROWSER_TIMEOUT_MS);
  let stableHash: string | null = null;
  let stableFrames = 0;
  let readinessError: unknown;

  const read = (shot: FrameCapture) => readGridLabFrame({
    id: "readiness-probe", binding: options.binding, capturedAtMs: now(),
    width: shot.width, height: shot.height, png: new Uint8Array(shot.png), sha256: "",
  }, decodePng(shot.png), GRID_LAB_PROFILE, { visual: true });
  while (now() < deadline) {
    try {
      const shot = await options.capture(MAX_CAPTURE_TIMEOUT_MS);
      const reading = read(shot);
      const hash = createHash("sha256").update(shot.png).digest("hex");
      stableFrames = reading.ready && hash === stableHash ? stableFrames + 1 : reading.ready ? 1 : 0;
      stableHash = reading.ready ? hash : null;
      if (stableFrames >= 3) {
        await sleep(250);
        const finalShot = await options.capture(MAX_CAPTURE_TIMEOUT_MS);
        if (read(finalShot).ready) return finalShot;
        readinessError = new Error("VISUAL_TARGET_NOT_STABLE");
      }
    } catch (error) {
      if (error instanceof Error && error.message === "FRAME_LAYOUT_MISMATCH") throw error;
      readinessError = error;
      stableHash = null;
      stableFrames = 0;
    }
    await sleep(100);
  }
  throw new Error("VISUAL_TARGET_NOT_READY", { cause: readinessError });
}

export async function openGridLabScreenTarget(options: OpenGridLabScreenTargetOptions): Promise<GridLabScreenTarget> {
  const url = fixtureUrl(options.url, options.fixture);
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({
    channel: options.browserChannel ?? "msedge",
    headless: options.headless ?? true,
    timeout: BROWSER_TIMEOUT_MS,
  });

  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({
      viewport: { width: GRID_LAB_PROFILE.viewport.width, height: GRID_LAB_PROFILE.viewport.height },
      deviceScaleFactor: 1,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", error => {
      if (pageErrors.length < 200) pageErrors.push(error.message.slice(0, 1000));
    });
    await page.goto(url, { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS });

    const binding = `grid-lab-browser:${randomUUID()}`;
    const capture = async (timeoutMs: number) => {
      const png = await screenshotPng(page, captureTimeout(timeoutMs));
      const decoded = decodePng(png);
      if (decoded.width !== GRID_LAB_PROFILE.viewport.width || decoded.height !== GRID_LAB_PROFILE.viewport.height) {
        throw new Error("FRAME_LAYOUT_MISMATCH");
      }
      return { png, width: decoded.width, height: decoded.height };
    };
    await captureReadyGridLabFrame({ binding, capture });
    const sampler = new EvidenceFrameSampler({ binding, capture }, options.evidence);
    const input = new BrowserInputDriver({
      keyboard: {
        down: key => page.keyboard.down(key),
        up: key => page.keyboard.up(key),
        press: key => page.keyboard.press(key),
      },
      mouse: {
        move: (x, y) => page.mouse.move(x, y),
        down: button => page.mouse.down({ button }),
        up: button => page.mouse.up({ button }),
        click: (x, y) => page.mouse.click(x, y),
      },
    } satisfies PlaywrightPageLike);
    const ownedContext = context;
    let closing: Promise<void> | undefined;

    return {
      binding,
      sampler,
      input,
      pageErrors: () => [...pageErrors],
      close: () => {
        closing ??= (async () => {
          let firstError: unknown;
          try {
            await ownedContext.close();
          } catch (error) {
            firstError ??= error;
          }
          try {
            await browser.close();
          } catch (error) {
            firstError ??= error;
          }
          if (firstError !== undefined) throw firstError;
        })();
        return closing;
      },
    };
  } catch (error) {
    let closeError: unknown;
    try {
      await context?.close();
    } catch (error) {
      closeError = error;
    }
    try {
      await browser.close();
    } catch (error) {
      closeError ??= error;
    }
    if (closeError !== undefined) throw new AggregateError([error, closeError], "VISUAL_TARGET_CLOSE_FAILED");
    throw error;
  }
}
