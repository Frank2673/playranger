import type { VisualAction, VisualFrame } from "../../../protocol/src/visual-agent.ts";
import { validateVisualAction } from "./action-schema.ts";

export interface InputDriver {
  dispatch(action: VisualAction, frame: VisualFrame, signal: AbortSignal): Promise<void>;
}

export interface InputGuardOptions {
  maxActionsPerSecond?: number;
  minIntervalMs?: number;
  now?: () => number;
}

export class VisualInputError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = code;
  }
}

export class InputGuard {
  private readonly maxActionsPerSecond: number;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly actionTimes: number[] = [];
  private readonly gamepadATimes: number[] = [];
  private lastActionAt: number | undefined;
  private lastActionSignature: string | undefined;

  constructor(options: InputGuardOptions = {}) {
    this.maxActionsPerSecond = options.maxActionsPerSecond ?? 4;
    this.minIntervalMs = options.minIntervalMs ?? 250;
    this.now = options.now ?? Date.now;
  }

  authorize(
    action: VisualAction,
    frame: VisualFrame,
    signal: AbortSignal,
    viewport?: { width: number; height: number },
  ): void {
    if (signal.aborted) throw new VisualInputError("VISUAL_INPUT_ABORTED");

    const validated = validateVisualAction(action);
    const now = this.now();
    if (now - frame.capturedAtMs > 750) throw new VisualInputError("VISUAL_FRAME_STALE");

    if (validated.kind === "pointer") {
      const maxX = Math.min(frame.width, viewport?.width ?? frame.width);
      const maxY = Math.min(frame.height, viewport?.height ?? frame.height);
      if (validated.x < 0 || validated.y < 0 || validated.x >= maxX || validated.y >= maxY) {
        throw new VisualInputError("VISUAL_COORDINATE_OUT_OF_BOUNDS");
      }
    }

    const signature = JSON.stringify(validated);
    if (
      this.lastActionAt !== undefined
      && this.lastActionSignature === signature
      && now - this.lastActionAt < 120
    ) {
      throw new VisualInputError("VISUAL_ACTION_DUPLICATE");
    }
    if (this.lastActionAt !== undefined && now - this.lastActionAt < this.minIntervalMs) {
      throw new VisualInputError("VISUAL_ACTION_RATE_LIMITED");
    }

    this.expire(this.actionTimes, now);
    if (this.actionTimes.length >= this.maxActionsPerSecond) {
      throw new VisualInputError("VISUAL_ACTION_RATE_LIMITED");
    }

    const isGamepadA = validated.kind === "gamepad" && validated.button === "A";
    if (isGamepadA) {
      this.expire(this.gamepadATimes, now);
      if (this.gamepadATimes.length >= 4) throw new VisualInputError("VISUAL_ACTION_RATE_LIMITED");
    }

    this.lastActionAt = now;
    this.lastActionSignature = signature;
    this.actionTimes.push(now);
    if (isGamepadA) this.gamepadATimes.push(now);
  }

  private expire(times: number[], now: number): void {
    const cutoff = now - 1000;
    let first = 0;
    while (first < times.length && times[first]! <= cutoff) first += 1;
    if (first > 0) times.splice(0, first);
  }
}

export interface PlaywrightKeyboardLike {
  down(key: string): Promise<void>;
  up(key: string): Promise<void>;
  press(key: string): Promise<void>;
}

export interface PlaywrightMouseLike {
  move(x: number, y: number): Promise<void>;
  down(button: "left" | "right" | "middle"): Promise<void>;
  up(button: "left" | "right" | "middle"): Promise<void>;
  click(x: number, y: number): Promise<void>;
}

export interface PlaywrightPageLike {
  keyboard: PlaywrightKeyboardLike;
  mouse: PlaywrightMouseLike;
}

const BROWSER_KEYS = {
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  KeyW: "w",
  KeyA: "a",
  KeyS: "s",
  KeyD: "d",
  Enter: "Enter",
  Escape: "Escape",
  Space: "Space",
  KeyE: "e",
} as const;

const BROWSER_GAMEPAD_BUTTONS: Partial<Record<NonNullable<Extract<VisualAction, { kind: "gamepad" }>["button"]>, string>> = {
  A: "Enter",
  B: "Escape",
  X: "e",
  Y: "x",
};

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new VisualInputError("VISUAL_INPUT_ABORTED");
}

function waitForDuration(durationMs: number, signal: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new VisualInputError("VISUAL_INPUT_ABORTED"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, durationMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class BrowserInputDriver implements InputDriver {
  constructor(private readonly page: PlaywrightPageLike) {}

  async dispatch(action: VisualAction, _frame: VisualFrame, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const validated = validateVisualAction(action);

    switch (validated.kind) {
      case "key":
        await this.holdKeys([BROWSER_KEYS[validated.key]], validated.durationMs, signal);
        return;
      case "pointer":
        await this.page.mouse.move(validated.x, validated.y);
        try {
          throwIfAborted(signal);
          await this.page.mouse.down(validated.button);
          await waitForDuration(validated.durationMs, signal);
        } finally {
          await this.page.mouse.up(validated.button);
        }
        return;
      case "analog": {
        const keys: string[] = [];
        if (validated.dx > 0.2) keys.push("ArrowRight");
        else if (validated.dx < -0.2) keys.push("ArrowLeft");
        if (validated.dy > 0.2) keys.push("ArrowDown");
        else if (validated.dy < -0.2) keys.push("ArrowUp");
        await this.holdKeys(keys, validated.durationMs, signal);
        return;
      }
      case "gamepad": {
        const hasStickInput = (validated.x ?? 0) !== 0 || (validated.y ?? 0) !== 0;
        if (hasStickInput || validated.button === null) {
          throw new VisualInputError("BROWSER_INPUT_UNSUPPORTED");
        }
        const mapped = BROWSER_GAMEPAD_BUTTONS[validated.button];
        if (!mapped) throw new VisualInputError("BROWSER_INPUT_UNSUPPORTED");
        await this.holdKeys([mapped], validated.durationMs, signal);
        return;
      }
    }
  }

  private async holdKeys(keys: string[], durationMs: number, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const pressed: string[] = [];
    try {
      for (const key of keys) {
        throwIfAborted(signal);
        await this.page.keyboard.down(key);
        pressed.push(key);
      }
      await waitForDuration(durationMs, signal);
    } finally {
      let releaseError: unknown;
      for (const key of pressed.reverse()) {
        try {
          await this.page.keyboard.up(key);
        } catch (error) {
          releaseError ??= error;
        }
      }
      if (releaseError !== undefined) throw releaseError;
    }
  }
}

export interface WindowsCommandContext {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type WindowsCommandRunner = (
  command: string,
  args: string[],
  input?: string,
  context?: WindowsCommandContext,
) => Promise<{ stdout: string }>;

const WINDOWS_INPUT_SCRIPT = "scripts/visual-agent/send-input.ps1";

export class WindowsInputDriver implements InputDriver {
  constructor(
    private readonly runner?: WindowsCommandRunner,
    private readonly expectedTitle?: string,
  ) {}

  async dispatch(action: VisualAction, _frame: VisualFrame, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const validated = validateVisualAction(action);
    if (validated.kind === "gamepad") throw new VisualInputError("WINDOWS_GAMEPAD_UNAVAILABLE");
    if (!this.runner) throw new VisualInputError("WINDOWS_INPUT_UNAVAILABLE");
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", WINDOWS_INPUT_SCRIPT];
    if (this.expectedTitle !== undefined) args.push("-ExpectedTitle", this.expectedTitle);
    try {
      await this.runner("powershell", args, JSON.stringify(validated), { signal });
    } catch (error) {
      throwIfAborted(signal);
      throw error;
    }
    throwIfAborted(signal);
  }
}

export interface GamepadProvider {
  press(button: string, durationMs: number, signal: AbortSignal): Promise<void>;
  move(x: number, y: number, durationMs: number, signal: AbortSignal): Promise<void>;
}

export type GamepadInputProvider = GamepadProvider;

export class GamepadInputDriver implements InputDriver {
  constructor(private readonly provider: GamepadProvider) {
    if (!provider || typeof provider.press !== "function" || typeof provider.move !== "function") {
      throw new VisualInputError("GAMEPAD_INPUT_UNAVAILABLE");
    }
  }

  async dispatch(action: VisualAction, _frame: VisualFrame, signal: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const validated = validateVisualAction(action);
    if (validated.kind !== "gamepad") throw new VisualInputError("VISUAL_ACTION_INVALID");

    const pending: Promise<void>[] = [];
    if (validated.button !== null) {
      pending.push(this.provider.press(validated.button, validated.durationMs, signal));
    }
    if (validated.x !== null || validated.y !== null) {
      pending.push(this.provider.move(validated.x ?? 0, validated.y ?? 0, validated.durationMs, signal));
    }
    await Promise.all(pending);
  }
}
