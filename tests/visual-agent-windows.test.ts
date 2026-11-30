import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { VisualAction, VisualFrame } from "../packages/protocol/src/visual-agent.ts";
import { FrameSampler } from "../packages/runner/src/visual-agent/frame-source.ts";
import { WindowsInputDriver, type WindowsCommandRunner } from "../packages/runner/src/visual-agent/input.ts";
import { openWindowsScreenTarget } from "../packages/runner/src/visual-agent/windows-target.ts";

const root = resolve(import.meta.dirname, "..");
const captureScript = join(root, "scripts", "visual-agent", "capture-screen.ps1");
const inputScript = join(root, "scripts", "visual-agent", "send-input.ps1");

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function png(width = 2, height = 2): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function helperOutput(width = 2, height = 2, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ width, height, png: png(width, height).toString("base64"), ...extra });
}

function frameAt(binding: string): VisualFrame {
  return {
    id: "frame-test", binding, capturedAtMs: Date.now(), width: 2, height: 2,
    sha256: "a".repeat(64), png: new Uint8Array([1]),
  };
}

async function rejectionCode(run: Promise<unknown>): Promise<string> {
  try {
    await run;
    return "<no-throw>";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openWindowsScreenTarget", () => {
  test("requires explicit authorization before invoking a runner", async () => {
    const runner = vi.fn<WindowsCommandRunner>();
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: false, region: { x: 0, y: 0, width: 2, height: 2 }, runner,
    }))).toBe("WINDOWS_TARGET_NOT_AUTHORIZED");
    expect(runner).not.toHaveBeenCalled();
  });

  test("rejects non-Windows hosts", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const runner = vi.fn<WindowsCommandRunner>();
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 }, runner,
    }))).toBe("WINDOWS_TARGET_PLATFORM_UNSUPPORTED");
    expect(runner).not.toHaveBeenCalled();
  });

  test("requires exactly one caller-authorized target", async () => {
    const runner = vi.fn<WindowsCommandRunner>();
    expect(await rejectionCode(openWindowsScreenTarget({ authorized: true, runner })))
      .toBe("WINDOWS_TARGET_REQUIRED");
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: true, windowTitle: "Game", region: { x: 0, y: 0, width: 2, height: 2 }, runner,
    }))).toBe("WINDOWS_TARGET_AMBIGUOUS");
    expect(runner).not.toHaveBeenCalled();
  });

  test.each(["", "   ", "Game\nOther", "x".repeat(257)])("rejects invalid window title %j", async title => {
    const runner = vi.fn<WindowsCommandRunner>();
    expect(await rejectionCode(openWindowsScreenTarget({ authorized: true, windowTitle: title, runner })))
      .toBe("WINDOWS_TARGET_TITLE_INVALID");
    expect(runner).not.toHaveBeenCalled();
  });

  test.each([
    { x: -1, y: 0, width: 2, height: 2 },
    { x: 0.5, y: 0, width: 2, height: 2 },
    { x: 0, y: 0, width: 0, height: 2 },
    { x: 0, y: 0, width: 2, height: Number.NaN },
    { x: 0, y: 0, width: 7681, height: 2 },
    { x: 0, y: 0, width: 2, height: 4321 },
    { x: 0, y: 0, width: 2, height: 2, extra: true },
  ])("rejects invalid region %j", async region => {
    const runner = vi.fn<WindowsCommandRunner>();
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: true, region: region as { x: number; y: number; width: number; height: number }, runner,
    }))).toBe("WINDOWS_TARGET_REGION_INVALID");
    expect(runner).not.toHaveBeenCalled();
  });

  test("opens a region target, validates the capture, and exposes sampler/input/diagnostics", async () => {
    const calls: { command: string; args: string[]; input?: string }[] = [];
    const runner: WindowsCommandRunner = async (command, args, input) => {
      calls.push({ command, args, input });
      return { stdout: helperOutput() };
    };
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 10, y: 20, width: 2, height: 2 }, runner,
    });
    expect(target.binding).toMatch(/^windows:[a-f0-9]{24}$/);
    expect(target.sampler).toBeInstanceOf(FrameSampler);
    expect(target.input).toBeInstanceOf(WindowsInputDriver);
    expect(calls[0]?.command).toBe("powershell");
    expect(calls[0]?.args).toContain("-Authorized");
    expect(calls[0]?.args).toContain("scripts/visual-agent/capture-screen.ps1");
    expect(JSON.parse(calls[0]!.args[calls[0]!.args.indexOf("-RegionJson") + 1]!))
      .toEqual({ x: 10, y: 20, width: 2, height: 2 });
    expect(target.diagnostics()).toMatchObject({
      authorized: true, platform: "win32", targetKind: "region", gamepad: "unavailable",
      region: { x: 10, y: 20, width: 2, height: 2 },
    });
    const frame = await target.sampler.captureFresh();
    expect(frame.binding).toBe(target.binding);
    expect(frame.width).toBe(2);
    expect(frame.sha256).toBe(createHash("sha256").update(png()).digest("hex"));
    await target.close();
    expect(target.diagnostics().closed).toBe(true);
  });

  test("captures only the exact foreground title and refreshes its screen origin", async () => {
    const calls: string[][] = [];
    const inputs: string[] = [];
    let origin = { x: 30, y: 40, width: 2, height: 2 };
    const runner: WindowsCommandRunner = async (_command, args, input) => {
      calls.push(args);
      if (args.some(arg => arg.endsWith("send-input.ps1"))) {
        inputs.push(input!);
        return { stdout: '{"ok":true}' };
      }
      return { stdout: helperOutput(origin.width, origin.height, { x: origin.x, y: origin.y }) };
    };
    const target = await openWindowsScreenTarget({ authorized: true, windowTitle: " Grid Lab ", runner });
    origin = { x: 50, y: 60, width: 2, height: 2 };
    await target.sampler.captureFresh();
    expect(calls[0]).toContain("Grid Lab");
    expect(calls[0]).toContain("-IncludeBounds");
    expect(target.diagnostics().origin).toEqual({ x: 50, y: 60 });
    await target.input.dispatch(
      { kind: "pointer", x: 1, y: 1, button: "left", durationMs: 1 },
      frameAt(target.binding), new AbortController().signal,
    );
    expect(JSON.parse(inputs[0]!)).toEqual({ kind: "pointer", x: 51, y: 61, button: "left", durationMs: 1 });
    const inputCall = calls.find(args => args.some(arg => arg.endsWith("send-input.ps1")))!;
    expect(inputCall).toContain("-ExpectedTitle");
    expect(inputCall[inputCall.indexOf("-ExpectedTitle") + 1]).toBe("Grid Lab");
    await target.close();
  });

  test.each([
    "not json", "{}", "[]", JSON.stringify({ width: 2, height: 2, png: "%%%" }),
    helperOutput(2, 2, { extra: true }), helperOutput(0, 2), helperOutput(2.5, 2),
    helperOutput(7681, 2), helperOutput(2, 4321),
    JSON.stringify({ width: 3, height: 2, png: png(2, 2).toString("base64") }),
  ])("rejects malformed or mismatched helper output %#", async stdout => {
    const target = await rejectionCode(openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async () => ({ stdout }),
    }));
    expect(target).toMatch(/^WINDOWS_CAPTURE_(JSON|DIMENSIONS|PNG)_INVALID$/);
  });

  test("requires foreground-window bounds when IncludeBounds is requested", async () => {
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: true, windowTitle: "Game",
      runner: async () => ({ stdout: helperOutput() }),
    }))).toBe("WINDOWS_CAPTURE_JSON_INVALID");
  });

  test("turns helper launch failures into actionable capture errors", async () => {
    const failure = new Error("powershell not found");
    expect(await rejectionCode(openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async () => { throw failure; },
    }))).toBe("WINDOWS_CAPTURE_FAILED");
  });

  test("rejects capture cancellation without accepting a late frame", async () => {
    const controller = new AbortController();
    let calls = 0;
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async (_command, _args, _input, context) => {
        if (calls++ === 0) return { stdout: helperOutput() };
        return await new Promise<{ stdout: string }>((resolve, reject) => {
          const signal = context?.signal;
          const onAbort = (): void => reject(new Error("aborted"));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener("abort", onAbort, { once: true });
          setTimeout(() => resolve({ stdout: helperOutput() }), 5);
        });
      },
    });
    // The opening probe must complete before the cancellable sampling call.
    expect(target.diagnostics().captureCount).toBe(1);
    await Promise.resolve();
    void controller.abort();
    expect(await rejectionCode(target.sampler.captureFresh(2000, false, controller.signal)))
      .toBe("FRAME_CAPTURE_ABORTED");
    expect(target.diagnostics().captureCount).toBe(1);
    await target.close();
  });

  test("translates region-relative pointers and releases input through the helper", async () => {
    const inputs: string[] = [];
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 10, y: 20, width: 2, height: 2 },
      runner: async (_command, args, input) => {
        if (args.some(arg => arg.endsWith("send-input.ps1"))) inputs.push(input!);
        return { stdout: args.some(arg => arg.endsWith("capture-screen.ps1")) ? helperOutput() : '{"ok":true}' };
      },
    });
    await target.input.dispatch(
      { kind: "pointer", x: 1, y: 1, button: "right", durationMs: 25 },
      frameAt(target.binding), new AbortController().signal,
    );
    expect(JSON.parse(inputs[0]!)).toEqual({ kind: "pointer", x: 11, y: 21, button: "right", durationMs: 25 });
    await target.close();
  });

  test("rejects pointer coordinates outside the captured target before input", async () => {
    let inputCalls = 0;
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 10, y: 20, width: 2, height: 2 },
      runner: async (_command, args) => {
        if (args.some(arg => arg.endsWith("send-input.ps1"))) inputCalls++;
        return { stdout: args.some(arg => arg.endsWith("capture-screen.ps1")) ? helperOutput() : '{"ok":true}' };
      },
    });
    expect(await rejectionCode(target.input.dispatch(
      { kind: "pointer", x: 2, y: 1, button: "left", durationMs: 1 },
      frameAt(target.binding), new AbortController().signal,
    ))).toBe("VISUAL_COORDINATE_OUT_OF_BOUNDS");
    expect(inputCalls).toBe(0);
    await target.close();
  });

  test("enforces low-frequency input and rejects stale or wrong-target frames", async () => {
    let inputCalls = 0;
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async (_command, args) => {
        if (args.some(arg => arg.endsWith("send-input.ps1"))) inputCalls++;
        return { stdout: args.some(arg => arg.endsWith("capture-screen.ps1")) ? helperOutput() : '{"ok":true}' };
      },
    });
    const signal = new AbortController().signal;
    const action: VisualAction = { kind: "key", key: "KeyW", durationMs: 1 };
    await target.input.dispatch(action, frameAt(target.binding), signal);
    expect(await rejectionCode(target.input.dispatch(
      { kind: "key", key: "KeyA", durationMs: 1 }, frameAt(target.binding), signal,
    ))).toBe("VISUAL_ACTION_RATE_LIMITED");
    expect(await rejectionCode(target.input.dispatch(action, frameAt("windows:other"), signal)))
      .toBe("WINDOWS_TARGET_FRAME_MISMATCH");
    expect(await rejectionCode(target.input.dispatch(
      { kind: "key", key: "KeyE", durationMs: 1 },
      { ...frameAt(target.binding), capturedAtMs: 0 }, signal,
    ))).toBe("VISUAL_FRAME_STALE");
    expect(inputCalls).toBe(1);
    await target.close();
  });

  test("rejects gamepad actions as unavailable", async () => {
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async () => ({ stdout: helperOutput() }),
    });
    expect(await rejectionCode(target.input.dispatch(
      { kind: "gamepad", button: "A", x: null, y: null, durationMs: 1 },
      frameAt(target.binding), new AbortController().signal,
    ))).toBe("WINDOWS_GAMEPAD_UNAVAILABLE");
    await target.close();
  });

  test("rejects malformed input helper acknowledgements", async () => {
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async (_command, args) => ({
        stdout: args.some(arg => arg.endsWith("capture-screen.ps1")) ? helperOutput() : '{"ok":false}',
      }),
    });
    expect(await rejectionCode(target.input.dispatch(
      { kind: "key", key: "KeyW", durationMs: 1 },
      frameAt(target.binding), new AbortController().signal,
    ))).toBe("WINDOWS_INPUT_RESPONSE_INVALID");
    await target.close();
  });

  test("does not dispatch after close", async () => {
    const target = await openWindowsScreenTarget({
      authorized: true, region: { x: 0, y: 0, width: 2, height: 2 },
      runner: async () => ({ stdout: helperOutput() }),
    });
    await target.close();
    await target.close();
    expect(await rejectionCode(target.input.dispatch(
      { kind: "key", key: "KeyW", durationMs: 1 },
      frameAt(target.binding), new AbortController().signal,
    ))).toBe("WINDOWS_TARGET_CLOSED");
  });
});

describe("WindowsInputDriver cancellation", () => {
  test("passes cancellation to the runner and rejects completion after abort", async () => {
    const controller = new AbortController();
    const driver = new WindowsInputDriver(async (_command, _args, _input, context) => {
      await new Promise<void>(resolve => context?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      return { stdout: '{"ok":true}' };
    });
    const pending = driver.dispatch(
      { kind: "key", key: "KeyW", durationMs: 10 }, frameAt("test"), controller.signal,
    );
    controller.abort();
    expect(await rejectionCode(pending)).toBe("VISUAL_INPUT_ABORTED");
  });

  test("normalizes runner rejections after cancellation", async () => {
    const controller = new AbortController();
    const driver = new WindowsInputDriver(async (_command, _args, _input, context) => {
      await new Promise<void>(resolve => context?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("helper exited during cancellation");
    });
    const pending = driver.dispatch(
      { kind: "key", key: "KeyW", durationMs: 10 }, frameAt("test"), controller.signal,
    );
    controller.abort();
    expect(await rejectionCode(pending)).toBe("VISUAL_INPUT_ABORTED");
  });

  test("rejects invalid and gamepad input before invoking PowerShell", async () => {
    const runner = vi.fn<WindowsCommandRunner>();
    const driver = new WindowsInputDriver(runner);
    const invalid = { kind: "key", key: "F12", durationMs: 1 } as unknown as VisualAction;
    expect(await rejectionCode(driver.dispatch(invalid, frameAt("test"), new AbortController().signal)))
      .toBe("VISUAL_ACTION_INVALID");
    expect(await rejectionCode(driver.dispatch(
      { kind: "gamepad", button: "A", x: null, y: null, durationMs: 1 },
      frameAt("test"), new AbortController().signal,
    ))).toBe("WINDOWS_GAMEPAD_UNAVAILABLE");
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("PowerShell helper safety and encoding", () => {
  test("both helpers are UTF-8 with BOM, including copies in a temporary directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "playranger-windows-"));
    try {
      for (const source of [captureScript, inputScript]) {
        const bytes = await readFile(source);
        expect(Array.from(bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
        const copy = join(directory, source.split(/[\\/]/).at(-1)!);
        await writeFile(copy, bytes);
        expect((await readFile(copy)).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("capture helper uses screen drawing only and requires authorization", async () => {
    const source = await readFile(captureScript, "utf8");
    expect(source).toContain("[switch]$Authorized");
    expect(source).toContain("Graphics");
    expect(source).toContain("CopyFromScreen");
    expect(source).toContain("GetForegroundWindow");
    expect(source).toContain("ConvertTo-Json");
    expect(source).not.toMatch(/ReadProcessMemory|WriteProcessMemory|SetWindowsHookEx|CreateRemoteThread/i);
  });

  test("input helper reads stdin, uses SendInput, and releases keys/buttons in finally", async () => {
    const source = await readFile(inputScript, "utf8");
    expect(source).toContain("[Console]::In.ReadToEnd()");
    expect(source).toContain("SendInput");
    expect(source).toContain("KEYEVENTF_KEYUP");
    expect(source).toContain("MOUSEEVENTF_LEFTUP");
    expect(source).toMatch(/finally\s*\{/);
    expect(source).toContain("WINDOWS_GAMEPAD_UNAVAILABLE");
    expect(source).not.toMatch(/ReadProcessMemory|WriteProcessMemory|SetWindowsHookEx|CreateRemoteThread|Add-Type\s+-Path/i);
  });
});
