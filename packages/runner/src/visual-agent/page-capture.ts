export interface ScreenshotPageLike {
  screenshot(options: { type: "png"; fullPage: false; timeout: number }): Promise<Uint8Array>;
}

// 2s capture stalls occur transiently (cold GPU/canvas/font load); one bounded retry
// keeps a single hiccup from aborting an otherwise healthy episode.
export async function screenshotPng(page: ScreenshotPageLike, timeoutMs: number): Promise<Uint8Array> {
  const options = { type: "png" as const, fullPage: false as const, timeout: timeoutMs };
  try {
    return new Uint8Array(await page.screenshot(options));
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return new Uint8Array(await page.screenshot(options));
    }
    throw error;
  }
}
