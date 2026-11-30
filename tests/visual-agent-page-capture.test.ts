import { expect, test, vi } from "vitest";
import { screenshotPng } from "../packages/runner/src/visual-agent/page-capture.ts";

function timeoutError(): Error {
  const error = new Error("page.screenshot: Timeout 2000ms exceeded.");
  error.name = "TimeoutError";
  return error;
}

test("retries exactly once when the browser screenshot call times out", async () => {
  const png = new Uint8Array([137, 80, 78, 71]);
  const screenshot = vi.fn()
    .mockRejectedValueOnce(timeoutError())
    .mockResolvedValueOnce(Buffer.from(png));

  await expect(screenshotPng({ screenshot }, 2000)).resolves.toEqual(png);
  expect(screenshot).toHaveBeenCalledTimes(2);
  expect(screenshot).toHaveBeenCalledWith({ type: "png", fullPage: false, timeout: 2000 });
});

test("does not retry non-timeout errors and still fails after a repeated timeout", async () => {
  const crash = vi.fn().mockRejectedValue(new Error("Target closed"));
  await expect(screenshotPng({ screenshot: crash }, 2000)).rejects.toThrow("Target closed");
  expect(crash).toHaveBeenCalledTimes(1);

  const stalled = vi.fn().mockRejectedValue(timeoutError());
  await expect(screenshotPng({ screenshot: stalled }, 2000)).rejects.toThrow("Timeout 2000ms exceeded");
  expect(stalled).toHaveBeenCalledTimes(2);
});
