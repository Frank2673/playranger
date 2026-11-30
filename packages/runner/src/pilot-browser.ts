import type { Browser, Page } from "@playwright/test";
import { canonical } from "../../protocol/src/index.ts";
import { PilotSnapshotSchema, type PilotCommand, type PilotSnapshot } from "../../protocol/src/pilot.ts";
import type { PilotBridge } from "../../sdk-web/src/pilot.ts";
import { localGameUrl } from "./visual-evidence.ts";

export interface PilotDriver {
  reset(pathId: string): Promise<PilotSnapshot>;
  capture(): Promise<{ snapshot: PilotSnapshot; png: Buffer }>;
  act(command: PilotCommand): Promise<void>;
  close(): Promise<void>;
}
type PilotWindow = Window & { __playrangerPilot?: PilotBridge };
export class PilotBrowser implements PilotDriver {
  private constructor(private browser: Browser, private page: Page) {}
  static async open(rawUrl: string): Promise<PilotBrowser> {
    const url = localGameUrl(rawUrl);
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYRANGER_BROWSER_CHANNEL });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: "block", acceptDownloads: false });
      await context.routeWebSocket("**/*", socket => socket.close());
      await context.route("**/*", route => {
        const requested = new URL(route.request().url());
        const request = route.request();
        const staticResource = ["script", "stylesheet", "image", "font", "media"].includes(request.resourceType());
        return request.method() === "GET" && !requested.search && !requested.hash
          && requested.origin === url.origin && (staticResource || (request.resourceType() === "document" && requested.href === url.href))
          ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(15000);
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded" });
      if (!response?.ok()) throw new Error("PILOT_PAGE_UNAVAILABLE");
      await page.waitForFunction(() => Boolean((window as PilotWindow).__playrangerPilot), null, { timeout: 10000 });
      return new PilotBrowser(browser, page);
    } catch (error) { await browser.close(); throw error; }
  }
  async reset(pathId: string): Promise<PilotSnapshot> {
    return PilotSnapshotSchema.parse(await this.page.evaluate(id => (window as PilotWindow).__playrangerPilot!.reset(id), pathId));
  }
  private async observe() {
    return PilotSnapshotSchema.parse(await this.page.evaluate(() => (window as PilotWindow).__playrangerPilot!.observe()));
  }
  async capture() {
    const before = await this.observe();
    const png = await this.page.screenshot({ timeout: 10000 });
    const after = await this.observe();
    if (canonical(before) !== canonical(after)) throw new Error("PILOT_FRAME_STATE_DRIFT");
    return { snapshot: after, png };
  }
  async act(command: PilotCommand): Promise<void> {
    await this.page.evaluate(value => (window as PilotWindow).__playrangerPilot!.act(value), command);
  }
  async close(): Promise<void> { await this.browser.close(); }
}
