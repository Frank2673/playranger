import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { captureReadyGridLabFrame } from "../packages/runner/src/visual-agent/browser-target.ts";

test("requires stable visual frames and a settle period before accepting the target", async () => {
  const png = new Uint8Array(await readFile(new URL("./fixtures/visual-agent/normal.png", import.meta.url)));
  const capture = vi.fn(async () => ({ png, width: 1440, height: 1050 }));
  const sleep = vi.fn(async (ms: number) => { now += ms; });
  let now = 0;

  const frame = await captureReadyGridLabFrame({
    binding: "readiness-test",
    capture,
    now: () => now,
    sleep,
    timeoutMs: 5000,
  });

  expect(frame.png).toEqual(png);
  expect(capture).toHaveBeenCalledTimes(4);
  expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([100, 100, 250]);
});
