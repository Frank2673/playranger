import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { VisualAction, VisualFrame } from "../../../protocol/src/visual-agent.ts";
import { validateVisualAction } from "./action-schema.ts";
import { FrameSampler, type FrameCapture } from "./frame-source.ts";
import {
  VisualInputError,
  InputGuard,
  WindowsInputDriver,
  type WindowsCommandContext,
  type WindowsCommandRunner,
} from "./input.ts";

const CAPTURE_SCRIPT = "scripts/visual-agent/capture-screen.ps1";
const INPUT_SCRIPT = "scripts/visual-agent/send-input.ps1";
const MAX_WIDTH = 7680;
const MAX_HEIGHT = 4320;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));

export interface WindowsTargetOptions {
  authorized: boolean;
  windowTitle?: string;
  region?: { x: number; y: number; width: number; height: number };
  runner?: WindowsCommandRunner;
}

export interface WindowsScreenTarget {
  binding: string;
  sampler: FrameSampler;
  input: WindowsInputDriver;
  close(): Promise<void>;
  diagnostics(): Record<string, unknown>;
}

type Region = NonNullable<WindowsTargetOptions["region"]>;
type Origin = Pick<Region, "x" | "y">;

function fail(code: string, cause?: unknown): never {
  throw new Error(code, cause === undefined ? undefined : { cause });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerIn(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function validateRegion(value: unknown): Region {
  if (!isRecord(value) || Object.keys(value).length !== 4
    || !Object.keys(value).every(key => ["x", "y", "width", "height"].includes(key))
    || !isIntegerIn(value.x, 0, 16384) || !isIntegerIn(value.y, 0, 16384)
    || !isIntegerIn(value.width, 1, MAX_WIDTH) || !isIntegerIn(value.height, 1, MAX_HEIGHT)) {
    fail("WINDOWS_TARGET_REGION_INVALID");
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

function validateTitle(value: unknown): string {
  if (typeof value !== "string") fail("WINDOWS_TARGET_TITLE_INVALID");
  const title = value.trim();
  if (title.length < 1 || title.length > 256 || /[\x00-\x1f\x7f]/u.test(title)) {
    fail("WINDOWS_TARGET_TITLE_INVALID");
  }
  return title;
}

function parseJsonOutput(stdout: string, code: string): unknown {
  if (typeof stdout !== "string" || Buffer.byteLength(stdout) > MAX_OUTPUT_BYTES) fail(code);
  try {
    return JSON.parse(stdout) as unknown;
  } catch (error) {
    fail(code, error);
  }
}

function parseCapture(stdout: string, includeBounds: boolean): FrameCapture & { origin?: Origin } {
  const value = parseJsonOutput(stdout, "WINDOWS_CAPTURE_JSON_INVALID");
  const required = includeBounds ? ["width", "height", "png", "x", "y"] : ["width", "height", "png"];
  if (!isRecord(value) || Object.keys(value).length !== required.length
    || !required.every(key => Object.hasOwn(value, key))) fail("WINDOWS_CAPTURE_JSON_INVALID");
  if (!isIntegerIn(value.width, 1, MAX_WIDTH) || !isIntegerIn(value.height, 1, MAX_HEIGHT)) {
    fail("WINDOWS_CAPTURE_DIMENSIONS_INVALID");
  }
  if (includeBounds && (!isIntegerIn(value.x, 0, 16384) || !isIntegerIn(value.y, 0, 16384))) {
    fail("WINDOWS_CAPTURE_DIMENSIONS_INVALID");
  }
  if (typeof value.png !== "string" || value.png.length === 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value.png)) {
    fail("WINDOWS_CAPTURE_PNG_INVALID");
  }
  const png = Buffer.from(value.png, "base64");
  if (png.length > MAX_OUTPUT_BYTES || png.toString("base64") !== value.png
    || png.length < 45 || !png.subarray(0, 8).equals(PNG_SIGNATURE)
    || png.toString("ascii", 12, 16) !== "IHDR"
    || png.readUInt32BE(16) !== value.width || png.readUInt32BE(20) !== value.height
    || png.toString("ascii", png.length - 8, png.length - 4) !== "IEND") {
    fail("WINDOWS_CAPTURE_PNG_INVALID");
  }
  return {
    width: value.width, height: value.height, png: new Uint8Array(png),
    ...(includeBounds ? { origin: { x: value.x as number, y: value.y as number } } : {}),
  };
}

function validateInputAck(stdout: string): void {
  const value = parseJsonOutput(stdout, "WINDOWS_INPUT_RESPONSE_INVALID");
  if (!isRecord(value) || Object.keys(value).length !== 1 || value.ok !== true) {
    fail("WINDOWS_INPUT_RESPONSE_INVALID");
  }
}

const bomChecks = new Map<string, Promise<void>>();

function requireUtf8Bom(script: string): Promise<void> {
  let check = bomChecks.get(script);
  if (!check) {
    check = readFile(script).then(bytes => {
      if (!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
        fail("WINDOWS_HELPER_BOM_MISSING");
      }
    });
    bomChecks.set(script, check);
  }
  return check;
}

function errorDetail(error: unknown): string {
  if (!isRecord(error)) return String(error).slice(0, 500);
  const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";
  const message = typeof error.message === "string" ? error.message : String(error);
  return `${message}${stderr ? `: ${stderr}` : ""}`.slice(0, 1000);
}

async function defaultRunner(
  command: string,
  args: string[],
  input = "",
  context: WindowsCommandContext = {},
): Promise<{ stdout: string }> {
  if (command !== "powershell") fail("WINDOWS_COMMAND_INVALID");
  const fileIndex = args.indexOf("-File");
  const helper = fileIndex >= 0 ? args[fileIndex + 1] : undefined;
  if (helper !== CAPTURE_SCRIPT && helper !== INPUT_SCRIPT) fail("WINDOWS_COMMAND_INVALID");
  const absoluteScript = resolve(repositoryRoot, helper);
  await requireUtf8Bom(absoluteScript);
  const isInput = helper === INPUT_SCRIPT;
  const timeoutMs = context.timeoutMs ?? (isInput ? 5000 : 2000);
  const stdout = await new Promise<string>((resolveOutput, reject) => {
    execFile(command, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", absoluteScript], {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES,
      // Let send-input.ps1 finish its finally block and release held input on cancellation.
      signal: isInput ? undefined : context.signal,
    }, (error, output, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolveOutput(output);
    }).stdin?.end(input);
  }).catch(error => {
    if (context.signal?.aborted) throw new DOMException("WINDOWS_COMMAND_ABORTED", "AbortError");
    const wrapped = new Error(`WINDOWS_HELPER_FAILED: ${errorDetail(error)}`);
    fail(isInput ? "WINDOWS_INPUT_FAILED" : "WINDOWS_CAPTURE_FAILED", wrapped);
  });
  if (context.signal?.aborted) throw new DOMException("WINDOWS_COMMAND_ABORTED", "AbortError");
  if (isInput) validateInputAck(stdout);
  return { stdout };
}

function captureArgs(target: { region?: Region; windowTitle?: string }, includeBounds: boolean): string[] {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", CAPTURE_SCRIPT, "-Authorized"];
  if (target.region) args.push("-RegionJson", JSON.stringify(target.region));
  else args.push("-WindowTitle", target.windowTitle!);
  if (includeBounds) args.push("-IncludeBounds");
  return args;
}

export async function openWindowsScreenTarget(options: WindowsTargetOptions): Promise<WindowsScreenTarget> {
  if (options?.authorized !== true) fail("WINDOWS_TARGET_NOT_AUTHORIZED");
  if (process.platform !== "win32") fail("WINDOWS_TARGET_PLATFORM_UNSUPPORTED");
  const hasTitle = options.windowTitle !== undefined;
  const hasRegion = options.region !== undefined;
  if (!hasTitle && !hasRegion) fail("WINDOWS_TARGET_REQUIRED");
  if (hasTitle && hasRegion) fail("WINDOWS_TARGET_AMBIGUOUS");
  const target = hasTitle
    ? { windowTitle: validateTitle(options.windowTitle) }
    : { region: validateRegion(options.region) };
  const includeBounds = hasTitle;
  const bindingHash = createHash("sha256").update(JSON.stringify(target)).digest("hex").slice(0, 24);
  const binding = `windows:${bindingHash}`;
  const baseRunner = options.runner ?? defaultRunner;
  let closed = false;
  let captureCount = 0;
  let inputCount = 0;
  let lastCaptureError: string | undefined;
  let origin: Origin | undefined = target.region ? { x: target.region.x, y: target.region.y } : undefined;
  let expected = target.region ? { width: target.region.width, height: target.region.height } : undefined;

  const assertOpen = (): void => {
    if (closed) fail("WINDOWS_TARGET_CLOSED");
  };
  const throwIfAborted = (signal?: AbortSignal): void => {
    if (signal?.aborted) throw new VisualInputError("VISUAL_INPUT_ABORTED");
  };

  const captureOnce = async (timeoutMs: number, signal?: AbortSignal): Promise<FrameCapture> => {
    assertOpen();
    throwIfAborted(signal);
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const result = await baseRunner("powershell", captureArgs(target, includeBounds), undefined, {
        signal: combined,
        timeoutMs,
      });
      assertOpen();
      throwIfAborted(signal);
      const parsed = parseCapture(result.stdout, includeBounds);
      if (expected && (parsed.width !== expected.width || parsed.height !== expected.height)) {
        fail("WINDOWS_CAPTURE_DIMENSIONS_MISMATCH");
      }
      if (target.region && (parsed.width !== target.region.width || parsed.height !== target.region.height)) {
        fail("WINDOWS_CAPTURE_DIMENSIONS_MISMATCH");
      }
      if (includeBounds) {
        if (!parsed.origin) fail("WINDOWS_CAPTURE_JSON_INVALID");
        origin = parsed.origin;
      }
      expected ??= { width: parsed.width, height: parsed.height };
      captureCount++;
      lastCaptureError = undefined;
      return { width: parsed.width, height: parsed.height, png: parsed.png };
    } catch (error) {
      if (signal?.aborted) throw new Error("FRAME_CAPTURE_ABORTED", { cause: error });
      if (timeout.aborted) fail("WINDOWS_CAPTURE_TIMEOUT", error);
      if (isRecord(error) && error.name === "AbortError") throw error;
      const message = error instanceof Error ? error.message : String(error);
      lastCaptureError = message.slice(0, 500);
      if (message.startsWith("WINDOWS_CAPTURE_") || message === "WINDOWS_TARGET_CLOSED") throw error;
      fail("WINDOWS_CAPTURE_FAILED", error);
    }
  };

  // A bounded opening probe verifies helper protocol and target availability without sampling repeatedly.
  await captureOnce(2000);
  const sampler = new FrameSampler({ binding, capture: captureOnce });
  const inputGuard = new InputGuard();
  const ackRunner: WindowsCommandRunner = async (command, args, input, context) => {
    const result = await baseRunner(command, args, input, context);
    validateInputAck(result.stdout);
    return result;
  };
  const input = new (class extends WindowsInputDriver {
    constructor(runner: WindowsCommandRunner, expectedTitle?: string) {
      super(runner, expectedTitle);
    }

    override async dispatch(action: VisualAction, frame: VisualFrame, signal: AbortSignal): Promise<void> {
      assertOpen();
      throwIfAborted(signal);
      const validated = validateVisualAction(action);
      if (validated.kind === "gamepad") throw new VisualInputError("WINDOWS_GAMEPAD_UNAVAILABLE");
      if (frame.binding !== binding || frame.width !== expected?.width || frame.height !== expected?.height) {
        throw new Error("WINDOWS_TARGET_FRAME_MISMATCH");
      }
      try {
        sampler.assertFresh(frame);
      } catch (error) {
        if (error instanceof Error && error.message === "FRAME_STALE") {
          throw new VisualInputError("VISUAL_FRAME_STALE");
        }
        throw error;
      }
      inputGuard.authorize(validated, frame, signal, expected);
      let translated = validated;
      if (validated.kind === "pointer") {
        if (!origin) throw new Error("WINDOWS_TARGET_ORIGIN_UNKNOWN");
        translated = { ...validated, x: origin.x + validated.x, y: origin.y + validated.y };
      }
      await super.dispatch(translated, frame, signal);
      throwIfAborted(signal);
      inputCount++;
    }
  })(ackRunner, target.windowTitle);

  return {
    binding,
    sampler,
    input,
    async close(): Promise<void> {
      closed = true;
    },
    diagnostics(): Record<string, unknown> {
      return {
        authorized: true,
        platform: "win32",
        targetKind: hasTitle ? "window" : "region",
        ...(hasTitle ? { windowTitle: target.windowTitle } : { region: { ...target.region! } }),
        origin: origin ? { ...origin } : null,
        width: expected?.width ?? null,
        height: expected?.height ?? null,
        binding,
        gamepad: "unavailable",
        nativeExecution: "unverified",
        captureCount,
        inputCount,
        lastCaptureError: lastCaptureError ?? null,
        closed,
        captureScript: CAPTURE_SCRIPT,
        inputScript: INPUT_SCRIPT,
      };
    },
  };
}
