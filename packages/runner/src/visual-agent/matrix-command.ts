import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { LocalModelClient, modelOptionsFromEnv } from "../model-client.ts";
import { runVisualMatrix, type VisualMatrixReport } from "./matrix.ts";
import type { GameId, VisualArm } from "./profile.ts";
import type { StructuredProvider } from "./model-policy.ts";

const GAMES: readonly GameId[] = ["grid-lab", "signal-sort"];
const ARMS: readonly VisualArm[] = ["baseline", "vlm"];
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

export interface VisualMatrixCommandOptions {
  output: string;
  resume: boolean;
  games: GameId[];
  seeds: number[];
  arms: VisualArm[];
  url?: string;
  browserChannel?: string;
  headed: boolean;
  json: boolean;
}

function commandError(code: string): Error {
  const error = new Error(code);
  error.name = code;
  return error;
}

function parseCsv(raw: string | undefined, fallback: readonly string[], code: string): string[] {
  if (raw === undefined) return [...fallback];
  const parts = raw.split(",").map(part => part.trim());
  if (parts.some(part => part.length === 0) || new Set(parts).size !== parts.length) throw commandError(code);
  return parts;
}

function parseSeeds(raw: string | undefined): number[] {
  if (raw === undefined) return Array.from({ length: 12 }, (_, index) => index + 1);
  const values: number[] = [];
  const seen = new Set<number>();
  for (const token of raw.split(",").map(part => part.trim())) {
    const range = /^(\d+)-(\d+)$/.exec(token);
    const single = /^\d+$/.exec(token);
    const start = range ? Number(range[1]) : single ? Number(token) : NaN;
    const end = range ? Number(range[2]) : single ? Number(token) : NaN;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end > 9999 || start > end) {
      throw commandError("VISUAL_MATRIX_SEEDS_INVALID");
    }
    for (let seed = start; seed <= end; seed += 1) {
      if (seen.has(seed)) throw commandError("VISUAL_MATRIX_SEEDS_INVALID");
      seen.add(seed);
      values.push(seed);
    }
    if (values.length > 9999) throw commandError("VISUAL_MATRIX_SEEDS_INVALID");
  }
  if (values.length === 0) throw commandError("VISUAL_MATRIX_SEEDS_INVALID");
  return values.sort((left, right) => left - right);
}

function validOutput(raw: string | undefined): string {
  if (!raw || raw.length > 512 || CONTROL_CHARACTERS.test(raw) || isAbsolute(raw)
    || /^[a-zA-Z]:/.test(raw) || raw.split(/[\\/]/).some(part => part === ".." || part === "")) {
    throw commandError("VISUAL_OUTPUT_INVALID");
  }
  return raw;
}

export function parseVisualMatrixCommandArgs(args: string[]): VisualMatrixCommandOptions {
  const counts = new Map<string, number>();
  for (const arg of args) {
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2).split("=")[0]!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if ([...counts.values()].some(count => count > 1)) throw commandError("INVALID_DUPLICATE_FLAG");
  const parsed = (() => {
    try {
      return parseArgs({
        args,
        allowPositionals: true,
        strict: true,
        options: {
          output: { type: "string" },
          resume: { type: "boolean", default: false },
          games: { type: "string" },
          seeds: { type: "string" },
          providers: { type: "string" },
          url: { type: "string" },
          "browser-channel": { type: "string" },
          headed: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      } as const);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw commandError("UNKNOWN_OPTION");
      if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw commandError("INVALID_ARGUMENT_VALUE");
      throw commandError("INVALID_ARGUMENT");
    }
  })();
  if (parsed.positionals.length !== 1 || parsed.positionals[0] !== "visual-matrix") {
    throw commandError("INVALID_ARGUMENT");
  }
  if (parsed.values.output === undefined) throw commandError("VISUAL_MATRIX_OUTPUT_REQUIRED");
  const games = parseCsv(parsed.values.games, GAMES, "VISUAL_MATRIX_GAMES_INVALID");
  if (games.some(game => !GAMES.includes(game as GameId))) throw commandError("VISUAL_MATRIX_GAMES_INVALID");
  const arms = parseCsv(parsed.values.providers, ARMS, "VISUAL_MATRIX_ARMS_INVALID");
  if (arms.some(arm => !ARMS.includes(arm as VisualArm))) throw commandError("VISUAL_MATRIX_ARMS_INVALID");
  const channel = parsed.values["browser-channel"];
  if (channel !== undefined && (!channel.trim() || channel.length > 120 || CONTROL_CHARACTERS.test(channel))) {
    throw commandError("BROWSER_CHANNEL_INVALID");
  }
  return {
    output: validOutput(parsed.values.output),
    resume: parsed.values.resume,
    games: games as GameId[],
    seeds: parseSeeds(parsed.values.seeds),
    arms: arms as VisualArm[],
    url: parsed.values.url,
    browserChannel: channel,
    headed: parsed.values.headed,
    json: parsed.values.json,
  };
}

function contained(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function runVisualMatrixCommand(args: string[], root: string): Promise<VisualMatrixReport> {
  const options = parseVisualMatrixCommandArgs(args);
  const repository = await realpath(root);
  const runsRoot = resolve(repository, "runs");
  const outputDir = resolve(repository, options.output);
  if (!contained(runsRoot, outputDir)) throw commandError("PATH_OUTSIDE_RUNS");
  await mkdir(runsRoot, { recursive: true });
  const runsReal = await realpath(runsRoot);
  if (!contained(repository, runsReal)) throw commandError("PATH_OUTSIDE_RUNS");
  if (!contained(runsReal, outputDir)) throw commandError("PATH_OUTSIDE_RUNS");

  let provider: StructuredProvider | undefined;
  if (options.arms.includes("vlm")) {
    try {
      provider = new LocalModelClient(modelOptionsFromEnv("vision"));
    } catch {
      provider = undefined;
    }
  }
  return runVisualMatrix({
    outputDir,
    games: options.games,
    seeds: options.seeds,
    arms: options.arms,
    resume: options.resume,
    provider,
    baseUrl: options.url,
    browserChannel: options.browserChannel,
    headed: options.headed,
  });
}

export function visualMatrixExitCode(report: Pick<VisualMatrixReport, "stopped" | "incompletePairs" | "invalidPairs">): number {
  return report.stopped || report.incompletePairs > 0 || report.invalidPairs > 0 ? 1 : 0;
}
