import { randomUUID } from "node:crypto";
import { mkdir, lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  VisualRunReportSchema,
  type VisualRunReport,
} from "../../../protocol/src/visual-agent.ts";
import { LocalModelClient, modelOptionsFromEnv } from "../model-client.ts";
import { openGridLabScreenTarget } from "./browser-target.ts";
import "./grid-lab-profile.ts";
import "./signal-sort-profile.ts";
import { createVisualEvidence } from "./evidence.ts";
import { decomposeTask } from "./planner.ts";
import { getGameProfile, type GameId, type VisualArm } from "./profile.ts";
import { runVisualAgent, runVisualEpisode, type VisualRuntimeResult } from "./runtime.ts";
import { openWindowsScreenTarget } from "./windows-target.ts";

const FIXTURES = new Set(["normal", "duplicate-reward", "blocked-route"]);
const TARGETS = new Set(["browser", "windows"]);
const PROVIDERS = new Set(["baseline", "model"]);
const GAMES = new Set(["grid-lab", "signal-sort"]);
const ARMS = new Set(["baseline", "vlm"]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

type Fixture = "normal" | "duplicate-reward" | "blocked-route";
type TargetKind = "browser" | "windows";
type Provider = "baseline" | "model";

export interface VisualAgentCommandOptions {
  mode: "legacy" | "profile";
  task: string;
  fixture: Fixture;
  target: TargetKind;
  provider: Provider;
  game?: GameId;
  seed?: number;
  arm?: VisualArm;
  url?: string;
  output: string;
  windows: boolean;
  windowTitle?: string;
  region?: { x: number; y: number; width: number; height: number };
  browserChannel?: string;
  headed: boolean;
  timeoutMs: number;
  maxActions: number;
  maxFrames: number;
  json: boolean;
}

export interface VisualAgentCommandResult extends VisualRuntimeResult {
  directory: string;
  pageErrors: string[];
  diagnostics: Record<string, unknown>;
}

export class VisualAgentCommandError extends Error {
  readonly exitCode = 3;

  constructor(code: string) {
    super(code);
    this.name = code;
  }
}

function argumentError(error: unknown): VisualAgentCommandError {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") return new VisualAgentCommandError("UNKNOWN_OPTION");
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") return new VisualAgentCommandError("INVALID_ARGUMENT_VALUE");
  return new VisualAgentCommandError("INVALID_ARGUMENT");
}

function boundedInteger(raw: string | undefined, fallback: number, maximum: number): number {
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) throw new VisualAgentCommandError("INVALID_VISUAL_BUDGET");
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > maximum) throw new VisualAgentCommandError("INVALID_VISUAL_BUDGET");
  return value;
}

function validateLocalUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new VisualAgentCommandError("VISUAL_URL_INVALID");
  }
  if (!["http:", "https:"].includes(url.protocol) || !LOCAL_HOSTS.has(url.hostname)
    || url.username || url.password || url.hash) {
    throw new VisualAgentCommandError("VISUAL_URL_INVALID");
  }
  return url.toString();
}

function parseRegion(raw: string): { x: number; y: number; width: number; height: number } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new VisualAgentCommandError("WINDOWS_REGION_INVALID");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new VisualAgentCommandError("WINDOWS_REGION_INVALID");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(",") !== "height,width,x,y") throw new VisualAgentCommandError("WINDOWS_REGION_INVALID");
  const { x, y, width, height } = record;
  if (![x, y, width, height].every(Number.isSafeInteger)
    || (x as number) < 0 || (y as number) < 0
    || (width as number) < 1 || (height as number) < 1) {
    throw new VisualAgentCommandError("WINDOWS_REGION_INVALID");
  }
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

export function parseVisualAgentCommandArgs(args: string[]): VisualAgentCommandOptions {
  const names = new Set([
    "task", "fixture", "target", "url", "output", "provider", "windows", "window-title",
    "region-json", "browser-channel", "headed", "timeout", "max-actions", "max-frames", "json",
    "game", "seed", "arm",
  ]);
  const counts = new Map<string, number>();
  for (const arg of args) {
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2).split("=")[0]!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if ([...counts.values()].some(count => count > 1)) throw new VisualAgentCommandError("INVALID_DUPLICATE_FLAG");

  const parsed = (() => {
    try {
      return parseArgs({
        args,
        allowPositionals: true,
        strict: true,
        options: {
          task: { type: "string" },
          fixture: { type: "string", default: "normal" },
          target: { type: "string", default: "browser" },
          url: { type: "string" },
          output: { type: "string" },
          provider: { type: "string", default: "baseline" },
          windows: { type: "boolean", default: false },
          "window-title": { type: "string" },
          "region-json": { type: "string" },
          "browser-channel": { type: "string" },
          headed: { type: "boolean", default: false },
          timeout: { type: "string" },
          "max-actions": { type: "string" },
          "max-frames": { type: "string" },
          json: { type: "boolean", default: false },
          game: { type: "string" },
          seed: { type: "string" },
          arm: { type: "string" },
        },
      } as const);
    } catch (error) {
      throw argumentError(error);
    }
  })();
  if (parsed.positionals.length !== 1 || parsed.positionals[0] !== "visual-agent") {
    throw new VisualAgentCommandError("INVALID_ARGUMENT");
  }
  for (const name of counts.keys()) if (!names.has(name)) throw new VisualAgentCommandError("UNKNOWN_OPTION");

  const values = parsed.values;
  const profileMode = counts.has("game") || counts.has("seed") || counts.has("arm");
  const fixture = values.fixture!;
  const target = values.target!;
  if (!TARGETS.has(target)) throw new VisualAgentCommandError("INVALID_VISUAL_TARGET");
  const provider = values.provider!;
  if (!PROVIDERS.has(provider)) throw new VisualAgentCommandError("INVALID_VISUAL_PROVIDER");

  if (profileMode) {
    if (!values.game) throw new VisualAgentCommandError("VISUAL_GAME_REQUIRED");
    if (!GAMES.has(values.game)) throw new VisualAgentCommandError("INVALID_VISUAL_GAME");
    if (target !== "browser" || values.windows || values["window-title"] !== undefined
      || values["region-json"] !== undefined) {
      throw new VisualAgentCommandError("PROFILE_WINDOWS_NOT_SUPPORTED");
    }
    if (!values.arm) throw new VisualAgentCommandError("VISUAL_ARM_REQUIRED");
    if (!ARMS.has(values.arm)) throw new VisualAgentCommandError("INVALID_VISUAL_ARM");
    if (counts.has("provider")) throw new VisualAgentCommandError("PROFILE_PROVIDER_NOT_APPLICABLE");
    if (!values.url) throw new VisualAgentCommandError("VISUAL_URL_REQUIRED");
    const seed = values.seed === undefined ? 1 : Number(values.seed);
    if (!/^[1-9]\d{0,3}$/.test(values.seed ?? "1") || !Number.isSafeInteger(seed) || seed < 1 || seed > 9999) {
      throw new VisualAgentCommandError("INVALID_VISUAL_SEED");
    }
    const profile = getGameProfile(values.game as GameId);
    if (!profile.fixtures.includes(fixture)) throw new VisualAgentCommandError("INVALID_VISUAL_FIXTURE");
    const requestedTask = values.task?.trim();
    if (requestedTask !== undefined && requestedTask !== profile.task) {
      throw new VisualAgentCommandError("PROFILE_TASK_MISMATCH");
    }
    if (values["browser-channel"] !== undefined
      && (!values["browser-channel"].trim() || values["browser-channel"].length > 120
        || CONTROL_CHARACTERS.test(values["browser-channel"]))) {
      throw new VisualAgentCommandError("BROWSER_CHANNEL_INVALID");
    }
    const profileOutput = values.output ?? join("runs", `visual-agent-${Date.now()}-${randomUUID()}`);
    if (!profileOutput || profileOutput.length > 512 || CONTROL_CHARACTERS.test(profileOutput) || isAbsolute(profileOutput)) {
      throw new VisualAgentCommandError("VISUAL_OUTPUT_INVALID");
    }
    return {
      mode: "profile",
      task: profile.task,
      fixture: fixture as Fixture,
      target: "browser",
      provider: "baseline",
      game: values.game as GameId,
      seed,
      arm: values.arm as VisualArm,
      url: validateLocalUrl(values.url),
      output: profileOutput,
      windows: false,
      browserChannel: values["browser-channel"],
      headed: values.headed!,
      timeoutMs: boundedInteger(values.timeout, 300_000, 600_000),
      maxActions: boundedInteger(values["max-actions"], 24, 24),
      maxFrames: boundedInteger(values["max-frames"], 200, 200),
      json: values.json!,
    };
  }

  const task = values.task?.trim();
  if (!task) throw new VisualAgentCommandError("TASK_REQUIRED");
  try {
    decomposeTask(task);
  } catch {
    throw new VisualAgentCommandError("UNKNOWN_TASK");
  }
  if (!FIXTURES.has(fixture)) throw new VisualAgentCommandError("INVALID_VISUAL_FIXTURE");
  const windows = values.windows!;
  const windowTitle = values["window-title"];
  const regionRaw = values["region-json"];
  if (target === "browser") {
    if (windows) throw new VisualAgentCommandError("WINDOWS_AUTHORIZATION_NOT_APPLICABLE");
    if (windowTitle !== undefined || regionRaw !== undefined) throw new VisualAgentCommandError("WINDOWS_TARGET_NOT_APPLICABLE");
    if (!values.url) throw new VisualAgentCommandError("VISUAL_URL_REQUIRED");
  } else {
    if (!windows) throw new VisualAgentCommandError("WINDOWS_AUTHORIZATION_REQUIRED");
    if (!windowTitle && !regionRaw) throw new VisualAgentCommandError("WINDOWS_TARGET_REQUIRED");
    if (windowTitle && regionRaw) throw new VisualAgentCommandError("WINDOWS_TARGET_CONFLICT");
    if (values.url !== undefined) throw new VisualAgentCommandError("VISUAL_URL_NOT_APPLICABLE");
  }
  const region = regionRaw === undefined ? undefined : parseRegion(regionRaw);
  if (target === "windows" && (values.headed || values["browser-channel"] !== undefined)) {
    throw new VisualAgentCommandError("BROWSER_OPTION_NOT_APPLICABLE");
  }
  if (windowTitle !== undefined && (!windowTitle.trim() || windowTitle.length > 512 || CONTROL_CHARACTERS.test(windowTitle))) {
    throw new VisualAgentCommandError("WINDOWS_TITLE_INVALID");
  }
  if (values["browser-channel"] !== undefined
    && (!values["browser-channel"].trim() || values["browser-channel"].length > 120 || CONTROL_CHARACTERS.test(values["browser-channel"]))) {
    throw new VisualAgentCommandError("BROWSER_CHANNEL_INVALID");
  }

  const output = values.output ?? join("runs", `visual-agent-${Date.now()}-${randomUUID()}`);
  if (!output || output.length > 512 || CONTROL_CHARACTERS.test(output) || isAbsolute(output)) {
    throw new VisualAgentCommandError("VISUAL_OUTPUT_INVALID");
  }
  return {
    mode: "legacy",
    task,
    fixture: fixture as Fixture,
    target: target as TargetKind,
    provider: provider as Provider,
    url: target === "browser" ? validateLocalUrl(values.url!) : undefined,
    output,
    windows,
    windowTitle,
    region,
    browserChannel: values["browser-channel"],
    headed: values.headed!,
    timeoutMs: boundedInteger(values.timeout, 60_000, 60_000),
    maxActions: boundedInteger(values["max-actions"], 24, 24),
    maxFrames: boundedInteger(values["max-frames"], 240, 1000),
    json: values.json!,
  };
}

function contained(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function createOutputDirectory(root: string, requested: string): Promise<string> {
  const repository = await realpath(root);
  const runs = resolve(repository, "runs");
  const candidate = resolve(repository, requested);
  if (!contained(runs, candidate)) throw new VisualAgentCommandError("PATH_OUTSIDE_RUNS");
  await mkdir(runs, { recursive: true });
  const runsReal = await realpath(runs);
  if (!contained(repository, runsReal)) throw new VisualAgentCommandError("PATH_OUTSIDE_RUNS");
  await mkdir(dirname(candidate), { recursive: true });
  const parent = await realpath(dirname(candidate));
  if (!contained(runsReal, parent) && parent !== runsReal) throw new VisualAgentCommandError("PATH_OUTSIDE_RUNS");
  try {
    await lstat(candidate);
    throw new VisualAgentCommandError("VISUAL_OUTPUT_EXISTS");
  } catch (error) {
    if (error instanceof VisualAgentCommandError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(candidate, { recursive: false });
  return candidate;
}

function targetOpenFailureReport(
  options: VisualAgentCommandOptions,
  target: string,
  startedAtMs: number,
  error: unknown,
): VisualRunReport {
  const endedAtMs = Date.now();
  const detail = error instanceof Error ? error.message : String(error);
  return VisualRunReportSchema.parse({
    schemaVersion: "1.0",
    taskId: `visual-${startedAtMs}`,
    target,
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    elapsedMs: Math.max(0, endedAtMs - startedAtMs),
    status: "INCONCLUSIVE",
    reason: `VISUAL_TARGET_OPEN_FAILED: ${detail}`.slice(0, 2000),
    actions: 0,
    modelCalls: 0,
    provider: {
      mode: options.provider === "model" ? "local-model" : "baseline",
      model: options.provider === "model" ? "configured-structured-provider" : "grid-lab-rule-baseline",
    },
    checks: [],
    anomalies: [{
      id: "anomaly-1", kind: "TARGET_OPEN_FAILED", atMs: endedAtMs, frameId: null,
      action: "terminate", detail: detail.slice(0, 1000),
    }],
    branches: { branches: [] },
    evidence: {},
    metrics: { perceptionHz: 0, p95ActionLatencyMs: 0, loopProbability: 0, anomalyRecall: null },
    limitations: [
      "Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.",
      "OCR and scene recognition are calibrated for the local Grid Lab fixture at 1440x1050 and DPR 1; other games require a new visual profile.",
      "Physical gamepad, native Windows execution, real VLA inference/training, and VM orchestration are not verified by this run.",
    ],
  });
}

function configuredModelProvider(kind: "text" | "vision"): LocalModelClient {
  try {
    return new LocalModelClient(modelOptionsFromEnv(kind));
  } catch (error) {
    const message = error instanceof Error ? error.message : "MODEL_CONFIG_INVALID";
    throw new VisualAgentCommandError(/^[A-Z][A-Z0-9_]{0,100}$/.test(message) ? message : "MODEL_CONFIG_INVALID");
  }
}

function statusExitCode(status: VisualRunReport["status"]): 0 | 1 | 2 | 3 {
  return status === "PASS" ? 0 : status === "FAIL" ? 1 : status === "INCONCLUSIVE" ? 2 : 3;
}

async function runVisualProfileCommand(
  options: VisualAgentCommandOptions,
  root: string,
): Promise<VisualAgentCommandResult> {
  const profile = getGameProfile(options.game!);
  const seedPlan = profile.seedPlan(options.seed!, options.fixture);
  const modelProvider = options.arm === "vlm" ? configuredModelProvider("vision") : undefined;
  const directory = await createOutputDirectory(root, options.output);
  const startedAtMs = Date.now();
  const report = await runVisualEpisode({
    runId: `visual-${startedAtMs}`,
    outputDir: directory,
    profile,
    seedPlan,
    arm: options.arm!,
    baseUrl: options.url,
    browserChannel: options.browserChannel,
    headed: options.headed,
    modelProvider,
    timeoutMs: options.timeoutMs,
    maxActions: options.maxActions,
    maxFrames: options.maxFrames,
  });
  return {
    report,
    exitCode: statusExitCode(report.status),
    readings: [],
    directory,
    pageErrors: [],
    diagnostics: {},
  };
}

export async function runVisualAgentCommand(
  args: string[],
  root: string,
): Promise<VisualAgentCommandResult> {
  const options = parseVisualAgentCommandArgs(args);
  if (options.mode === "profile") return runVisualProfileCommand(options, root);
  let modelProvider: LocalModelClient | undefined;
  if (options.provider === "model") {
    modelProvider = configuredModelProvider("text");
  }
  const directory = await createOutputDirectory(root, options.output);
  const evidence = await createVisualEvidence(directory);
  const startedAtMs = Date.now();
  let target: Awaited<ReturnType<typeof openGridLabScreenTarget>> | Awaited<ReturnType<typeof openWindowsScreenTarget>>;
  try {
    target = options.target === "browser"
      ? await openGridLabScreenTarget({
        url: options.url!, fixture: options.fixture,
        browserChannel: options.browserChannel, headless: !options.headed,
      })
      : await openWindowsScreenTarget({
        authorized: options.windows,
        windowTitle: options.windowTitle,
        region: options.region,
      });
  } catch (error) {
    const report = targetOpenFailureReport(options, `grid-lab-${options.target}:unavailable`, startedAtMs, error);
    await evidence.writeReport(report);
    await evidence.finalize();
    return { report, exitCode: 2, readings: [], directory, pageErrors: [], diagnostics: {} };
  }

  const result = await runVisualAgent({
    target,
    evidence,
    task: options.task,
    taskId: `visual-${startedAtMs}`,
    fixture: options.fixture,
    provider: options.provider,
    modelProvider,
    timeoutMs: options.timeoutMs,
    maxActions: options.maxActions,
    maxFrames: options.maxFrames,
  });
  const pageErrors = "pageErrors" in target && typeof target.pageErrors === "function"
    ? target.pageErrors()
    : [];
  const diagnostics = "diagnostics" in target && typeof target.diagnostics === "function"
    ? target.diagnostics()
    : {};
  return { ...result, directory, pageErrors, diagnostics };
}
