import { describe, expect, test } from "vitest";
import type { VisualAction, VisualFrame } from "../packages/protocol/src/visual-agent.ts";
import { validateVisualAction } from "../packages/runner/src/visual-agent/action-schema.ts";
import {
  BrowserInputDriver, GamepadInputDriver, InputGuard, type GamepadProvider, type PlaywrightPageLike,
  WindowsInputDriver, type WindowsCommandRunner,
} from "../packages/runner/src/visual-agent/input.ts";

function errorCode(run: () => unknown): string {
  try {
    run();
    return "<no-throw>";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function frameAt(capturedAtMs: number): VisualFrame {
  return {
    id: `frame-${capturedAtMs}`, binding: "internal-test", capturedAtMs,
    width: 100, height: 80, sha256: "a".repeat(64), png: new Uint8Array([1]),
  };
}

function pointer(x: number, y = 0): VisualAction {
  return { kind: "pointer", x, y, button: "left", durationMs: 1 };
}

function authorizeAt(guard: InputGuard, action: VisualAction, atMs: number): void {
  guard.authorize(action, frameAt(atMs), new AbortController().signal);
}

function browserDouble(): { page: PlaywrightPageLike; calls: string[] } {
  const calls: string[] = [];
  const page: PlaywrightPageLike = {
    keyboard: {
      down: async key => { calls.push(`keyboard.down:${key}`); },
      up: async key => { calls.push(`keyboard.up:${key}`); },
      press: async key => { calls.push(`keyboard.press:${key}`); },
    },
    mouse: {
      move: async (x, y) => { calls.push(`mouse.move:${x},${y}`); },
      down: async button => { calls.push(`mouse.down:${button}`); },
      up: async button => { calls.push(`mouse.up:${button}`); },
      click: async (x, y) => { calls.push(`mouse.click:${x},${y}`); },
    },
  };
  return { page, calls };
}

type GamepadCall =
  | { kind: "press"; button: string; durationMs: number; signal: AbortSignal }
  | { kind: "move"; x: number; y: number; durationMs: number; signal: AbortSignal };

function gamepadDouble(): { provider: GamepadProvider; calls: GamepadCall[] } {
  const calls: GamepadCall[] = [];
  const provider: GamepadProvider = {
    press: async (button, durationMs, signal) => { calls.push({ kind: "press", button, durationMs, signal }); },
    move: async (x, y, durationMs, signal) => { calls.push({ kind: "move", x, y, durationMs, signal }); },
  };
  return { provider, calls };
}

describe("visual action validation", () => {
  test("returns a validated protocol action", () => {
    const action = { kind: "key", key: "KeyW", durationMs: 80 } as const;
    expect(validateVisualAction(action)).toEqual(action);
  });

  test("rejects dangerous and unknown keys with a stable code", () => {
    expect(errorCode(() => validateVisualAction({ kind: "key", key: "F12", durationMs: 80 }))).toBe("VISUAL_ACTION_INVALID");
    expect(errorCode(() => validateVisualAction({ kind: "key", key: "KeyQ", durationMs: 80 }))).toBe("VISUAL_ACTION_INVALID");
    expect(errorCode(() => validateVisualAction({ kind: "key", key: "KeyW", durationMs: 80, extra: true }))).toBe("VISUAL_ACTION_INVALID");
  });

  test("rejects NaN and out-of-range analog values with a stable code", () => {
    expect(errorCode(() => validateVisualAction({ kind: "analog", dx: Number.NaN, dy: 0, durationMs: 80 }))).toBe("VISUAL_ACTION_INVALID");
    expect(errorCode(() => validateVisualAction({ kind: "analog", dx: 1.01, dy: 0, durationMs: 80 }))).toBe("VISUAL_ACTION_INVALID");
  });
});

describe("InputGuard", () => {
  test("enforces the default 250ms minimum interval without consuming rejected slots", () => {
    let now = 1000;
    const guard = new InputGuard({ now: () => now });
    const frame = frameAt(1000);
    const signal = new AbortController().signal;
    guard.authorize(pointer(0), frame, signal);
    now = 1100;
    expect(errorCode(() => guard.authorize(pointer(1), frameAt(now), signal))).toBe("VISUAL_ACTION_RATE_LIMITED");
    now = 1250;
    expect(() => guard.authorize(pointer(2), frameAt(now), signal)).not.toThrow();
  });

  test("limits actions to four per rolling second", () => {
    let now = 0;
    const guard = new InputGuard({ now: () => now });
    for (const [index, at] of [0, 250, 500, 750].entries()) {
      now = at;
      expect(() => authorizeAt(guard, pointer(index), at)).not.toThrow();
    }
    now = 999;
    expect(errorCode(() => authorizeAt(guard, pointer(4), now))).toBe("VISUAL_ACTION_RATE_LIMITED");
    now = 1000;
    expect(() => authorizeAt(guard, pointer(4), now)).not.toThrow();
  });

  test("expires custom rolling-window entries at exactly one second", () => {
    let now = 1000;
    const guard = new InputGuard({ maxActionsPerSecond: 2, minIntervalMs: 0, now: () => now });
    authorizeAt(guard, pointer(0), 1000);
    now = 1100;
    authorizeAt(guard, pointer(1), 1100);
    now = 1999;
    expect(errorCode(() => authorizeAt(guard, pointer(2), now))).toBe("VISUAL_ACTION_RATE_LIMITED");
    now = 2000;
    expect(() => authorizeAt(guard, pointer(2), now)).not.toThrow();
  });

  test("debounces identical actions for 120ms", () => {
    let now = 0;
    const guard = new InputGuard({ maxActionsPerSecond: 100, minIntervalMs: 0, now: () => now });
    const action = pointer(10, 20);
    authorizeAt(guard, action, 0);
    now = 119;
    expect(errorCode(() => authorizeAt(guard, action, now))).toBe("VISUAL_ACTION_DUPLICATE");
    now = 120;
    expect(() => authorizeAt(guard, action, now)).not.toThrow();
  });

  test("rejects frames older than 750ms and accepts the boundary", () => {
    const guard = new InputGuard({ now: () => 1751 });
    const signal = new AbortController().signal;
    expect(errorCode(() => guard.authorize(pointer(0), frameAt(1000), signal))).toBe("VISUAL_FRAME_STALE");
    expect(() => guard.authorize(pointer(0), frameAt(1001), signal)).not.toThrow();
  });

  test("rejects an aborted signal before authorizing input", () => {
    const guard = new InputGuard({ now: () => 1000 });
    const controller = new AbortController();
    controller.abort();
    expect(errorCode(() => guard.authorize(pointer(0), frameAt(1000), controller.signal))).toBe("VISUAL_INPUT_ABORTED");
  });

  test("rejects pointer coordinates on or outside the frame boundary", () => {
    const guard = new InputGuard({ now: () => 1000 });
    const signal = new AbortController().signal;
    const frame = frameAt(1000);
    expect(errorCode(() => guard.authorize(pointer(100), frame, signal))).toBe("VISUAL_COORDINATE_OUT_OF_BOUNDS");
    expect(errorCode(() => guard.authorize(pointer(0, 80), frame, signal))).toBe("VISUAL_COORDINATE_OUT_OF_BOUNDS");
  });

  test("applies the smaller optional viewport bound", () => {
    const guard = new InputGuard({ now: () => 1000 });
    const signal = new AbortController().signal;
    const frame = frameAt(1000);
    expect(errorCode(() => guard.authorize(pointer(50, 39), frame, signal, { width: 50, height: 40 }))).toBe("VISUAL_COORDINATE_OUT_OF_BOUNDS");
    expect(() => guard.authorize(pointer(49.5, 39.5), frame, signal, { width: 50, height: 40 })).not.toThrow();
  });

  test("revalidates typed input to block dangerous keys and NaN analog values", () => {
    const guard = new InputGuard({ now: () => 1000 });
    const signal = new AbortController().signal;
    const frame = frameAt(1000);
    const dangerous = { kind: "key", key: "F12", durationMs: 1 } as unknown as VisualAction;
    const analog = { kind: "analog", dx: Number.NaN, dy: 0, durationMs: 1 } as VisualAction;
    expect(errorCode(() => guard.authorize(dangerous, frame, signal))).toBe("VISUAL_ACTION_INVALID");
    expect(errorCode(() => guard.authorize(analog, frame, signal))).toBe("VISUAL_ACTION_INVALID");
  });

  test("caps repeated gamepad A presses at 4Hz even with a higher global limit", () => {
    let now = 0;
    const guard = new InputGuard({ maxActionsPerSecond: 10, minIntervalMs: 0, now: () => now });
    const action: VisualAction = { kind: "gamepad", button: "A", x: null, y: null, durationMs: 1 };
    for (const at of [0, 250, 500, 750]) {
      now = at;
      expect(() => authorizeAt(guard, action, at)).not.toThrow();
    }
    now = 999;
    expect(errorCode(() => authorizeAt(guard, action, now))).toBe("VISUAL_ACTION_RATE_LIMITED");
    now = 1000;
    expect(() => authorizeAt(guard, action, now)).not.toThrow();
  });
});

describe("BrowserInputDriver", () => {
  test.each([
    ["KeyW", "w"], ["KeyA", "a"], ["KeyS", "s"], ["KeyD", "d"],
    ["Space", "Space"], ["KeyE", "e"],
  ] as const)("maps %s to %s and releases it", async (code, mapped) => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    await driver.dispatch({ kind: "key", key: code, durationMs: 1 }, frameAt(0), new AbortController().signal);
    expect(calls).toEqual([`keyboard.down:${mapped}`, `keyboard.up:${mapped}`]);
  });

  test("moves the pointer to absolute frame coordinates", async () => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    await driver.dispatch(pointer(10.5, 20), frameAt(0), new AbortController().signal);
    expect(calls).toEqual(["mouse.move:10.5,20", "mouse.down:left", "mouse.up:left"]);
  });

  test("maps analog directions to a safely released keyboard chord", async () => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    await driver.dispatch({ kind: "analog", dx: 1, dy: -1, durationMs: 1 }, frameAt(0), new AbortController().signal);
    expect(calls).toEqual([
      "keyboard.down:ArrowRight", "keyboard.down:ArrowUp",
      "keyboard.up:ArrowUp", "keyboard.up:ArrowRight",
    ]);
  });

  test.each([["A", "Enter"], ["B", "Escape"], ["X", "e"], ["Y", "x"]] as const)(
    "maps gamepad %s to %s",
    async (button, mapped) => {
      const { page, calls } = browserDouble();
      const driver = new BrowserInputDriver(page);
      await driver.dispatch({ kind: "gamepad", button, x: null, y: null, durationMs: 1 }, frameAt(0), new AbortController().signal);
      expect(calls).toEqual([`keyboard.down:${mapped}`, `keyboard.up:${mapped}`]);
    },
  );

  test("explicitly rejects gamepad sticks without a browser mapping", async () => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    await expect(driver.dispatch(
      { kind: "gamepad", button: null, x: 0.5, y: 0, durationMs: 1 },
      frameAt(0),
      new AbortController().signal,
    )).rejects.toThrow("BROWSER_INPUT_UNSUPPORTED");
    expect(calls).toEqual([]);
  });

  test("allows a mapped gamepad button with neutral stick values", async () => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    await driver.dispatch(
      { kind: "gamepad", button: "A", x: 0, y: 0, durationMs: 1 },
      frameAt(0),
      new AbortController().signal,
    );
    expect(calls).toEqual(["keyboard.down:Enter", "keyboard.up:Enter"]);
  });

  test("rejects an aborted signal without touching the page", async () => {
    const { page, calls } = browserDouble();
    const driver = new BrowserInputDriver(page);
    const controller = new AbortController();
    controller.abort();
    await expect(driver.dispatch(
      { kind: "key", key: "KeyW", durationMs: 1 },
      frameAt(0),
      controller.signal,
    )).rejects.toThrow("VISUAL_INPUT_ABORTED");
    expect(calls).toEqual([]);
  });
});

describe("WindowsInputDriver", () => {
  test("fails explicitly when no helper runner is available", async () => {
    const driver = new WindowsInputDriver();
    await expect(driver.dispatch(pointer(1), frameAt(0), new AbortController().signal))
      .rejects.toThrow("WINDOWS_INPUT_UNAVAILABLE");
  });

  test("sends only validated action JSON to the PowerShell input script", async () => {
    const calls: { command: string; args: string[]; input?: string }[] = [];
    const runner: WindowsCommandRunner = async (command, args, input) => {
      calls.push({ command, args, input });
      return { stdout: "ok" };
    };
    const driver = new WindowsInputDriver(runner);
    const action: VisualAction = { kind: "key", key: "KeyE", durationMs: 40 };
    await driver.dispatch(action, frameAt(0), new AbortController().signal);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("powershell");
    expect(calls[0]?.args).toContain("-File");
    const fileIndex = calls[0]!.args.indexOf("-File");
    expect(calls[0]!.args[fileIndex + 1]).toBe("scripts/visual-agent/send-input.ps1");
    expect(JSON.parse(calls[0]!.input!)).toEqual(action);
  });

  test("does not invoke the helper for an invalid action", async () => {
    let invoked = false;
    const runner: WindowsCommandRunner = async () => {
      invoked = true;
      return { stdout: "ok" };
    };
    const driver = new WindowsInputDriver(runner);
    const action = { kind: "analog", dx: Number.NaN, dy: 0, durationMs: 1 } as VisualAction;
    await expect(driver.dispatch(action, frameAt(0), new AbortController().signal))
      .rejects.toThrow("VISUAL_ACTION_INVALID");
    expect(invoked).toBe(false);
  });
});

describe("GamepadInputDriver", () => {
  test("forwards a validated button press and abort signal", async () => {
    const { provider, calls } = gamepadDouble();
    const driver = new GamepadInputDriver(provider);
    const signal = new AbortController().signal;
    await driver.dispatch({ kind: "gamepad", button: "A", x: null, y: null, durationMs: 40 }, frameAt(0), signal);
    expect(calls).toEqual([{ kind: "press", button: "A", durationMs: 40, signal }]);
  });

  test("forwards bounded stick values and defaults a missing axis to zero", async () => {
    const { provider, calls } = gamepadDouble();
    const driver = new GamepadInputDriver(provider);
    const signal = new AbortController().signal;
    await driver.dispatch({ kind: "gamepad", button: null, x: 0.25, y: null, durationMs: 80 }, frameAt(0), signal);
    expect(calls).toEqual([{ kind: "move", x: 0.25, y: 0, durationMs: 80, signal }]);
  });

  test("rejects a provider without both required operations", () => {
    const provider = { press: async () => undefined } as unknown as GamepadProvider;
    expect(() => new GamepadInputDriver(provider)).toThrow("GAMEPAD_INPUT_UNAVAILABLE");
  });

  test("propagates provider failures", async () => {
    const failure = new Error("gamepad disconnected");
    const provider: GamepadProvider = {
      press: async () => { throw failure; },
      move: async () => undefined,
    };
    const driver = new GamepadInputDriver(provider);
    await expect(driver.dispatch(
      { kind: "gamepad", button: "A", x: null, y: null, durationMs: 40 },
      frameAt(0),
      new AbortController().signal,
    )).rejects.toBe(failure);
  });

  test("rejects NaN and out-of-range stick values before calling the provider", async () => {
    const { provider, calls } = gamepadDouble();
    const driver = new GamepadInputDriver(provider);
    const signal = new AbortController().signal;
    const nan = { kind: "gamepad", button: null, x: Number.NaN, y: 0, durationMs: 1 } as VisualAction;
    const outOfRange = { kind: "gamepad", button: null, x: 0, y: -1.01, durationMs: 1 } as VisualAction;
    await expect(driver.dispatch(nan, frameAt(0), signal)).rejects.toThrow("VISUAL_ACTION_INVALID");
    await expect(driver.dispatch(outOfRange, frameAt(0), signal)).rejects.toThrow("VISUAL_ACTION_INVALID");
    expect(calls).toEqual([]);
  });

  test("does not call the provider after abort", async () => {
    const { provider, calls } = gamepadDouble();
    const driver = new GamepadInputDriver(provider);
    const controller = new AbortController();
    controller.abort();
    await expect(driver.dispatch(
      { kind: "gamepad", button: "A", x: null, y: null, durationMs: 40 },
      frameAt(0),
      controller.signal,
    )).rejects.toThrow("VISUAL_INPUT_ABORTED");
    expect(calls).toEqual([]);
  });

  test("rejects non-gamepad actions before calling the provider", async () => {
    const { provider, calls } = gamepadDouble();
    const driver = new GamepadInputDriver(provider);
    await expect(driver.dispatch(
      { kind: "key", key: "KeyW", durationMs: 1 },
      frameAt(0),
      new AbortController().signal,
    )).rejects.toThrow("VISUAL_ACTION_INVALID");
    expect(calls).toEqual([]);
  });
});
