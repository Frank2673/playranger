import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  parseVisualAgentCommandArgs,
  runVisualAgentCommand,
} from "../packages/runner/src/visual-agent/command.ts";
import { parseVisualMatrixCommandArgs } from "../packages/runner/src/visual-agent/matrix-command.ts";

const TASK = "拿到钥匙并验证宝箱只发一次奖励";
const BROWSER_ARGS = [
  "visual-agent", "--task", TASK, "--fixture", "normal", "--target", "browser",
  "--url", "http://127.0.0.1:4317", "--output", "runs/visual-agent-test",
];

function withValue(args: string[], name: string, value: string): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === `--${name}`) {
      index += 1;
      continue;
    }
    result.push(args[index]!);
  }
  return [...result, `--${name}`, value];
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "playranger-visual-command-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("visual-agent command arguments", () => {
  test("parses the approved browser invocation with bounded defaults", () => {
    const parsed = parseVisualAgentCommandArgs(BROWSER_ARGS);
    expect(parsed).toMatchObject({
      task: TASK,
      fixture: "normal",
      target: "browser",
      url: "http://127.0.0.1:4317/",
      output: "runs/visual-agent-test",
      provider: "baseline",
      timeoutMs: 60_000,
      maxActions: 24,
      maxFrames: 240,
      windows: false,
      headed: false,
    });
  });

  test.each([
    [["visual-agent", "--target", "browser", "--url", "http://127.0.0.1:4317"], "TASK_REQUIRED"],
    [["visual-agent", "--task", "随便玩玩", "--url", "http://127.0.0.1:4317"], "UNKNOWN_TASK"],
    [withValue(BROWSER_ARGS, "fixture", "other"), "INVALID_VISUAL_FIXTURE"],
    [withValue(BROWSER_ARGS, "target", "mobile"), "INVALID_VISUAL_TARGET"],
    [withValue(BROWSER_ARGS, "provider", "vla"), "INVALID_VISUAL_PROVIDER"],
    [["visual-agent", "--task", TASK, "--target", "browser"], "VISUAL_URL_REQUIRED"],
    [withValue(BROWSER_ARGS, "url", "https://example.com"), "VISUAL_URL_INVALID"],
    [withValue(BROWSER_ARGS, "url", "http://user:pass@127.0.0.1:4317"), "VISUAL_URL_INVALID"],
    [withValue(BROWSER_ARGS, "url", "http://127.0.0.1:4317/#secret"), "VISUAL_URL_INVALID"],
    [withValue(BROWSER_ARGS, "output", "../escape"), "PATH_OUTSIDE_RUNS"],
    [withValue(BROWSER_ARGS, "output", "other/escape"), "PATH_OUTSIDE_RUNS"],
    [withValue(BROWSER_ARGS, "timeout", "0"), "INVALID_VISUAL_BUDGET"],
    [withValue(BROWSER_ARGS, "max-actions", "25"), "INVALID_VISUAL_BUDGET"],
    [withValue(BROWSER_ARGS, "max-frames", "1001"), "INVALID_VISUAL_BUDGET"],
    [[...BROWSER_ARGS, "--task", TASK], "INVALID_DUPLICATE_FLAG"],
    [[...BROWSER_ARGS, "--unknown"], "UNKNOWN_OPTION"],
  ])("rejects invalid arguments before opening a target: %s", async (args, code) => {
    await expect(runVisualAgentCommand(args, root)).rejects.toThrow(code);
  });

  test("Windows requires explicit authorization and one exact target", async () => {
    const windowsArgs = ["visual-agent", "--task", TASK, "--target", "windows", "--output", "runs/windows"];
    await expect(runVisualAgentCommand(windowsArgs, root)).rejects.toThrow("WINDOWS_AUTHORIZATION_REQUIRED");
    await expect(runVisualAgentCommand([...windowsArgs, "--windows"], root))
      .rejects.toThrow("WINDOWS_TARGET_REQUIRED");
    await expect(runVisualAgentCommand([
      ...windowsArgs, "--windows", "--window-title", "Grid Lab", "--region-json", '{"x":0,"y":0,"width":800,"height":600}',
    ], root)).rejects.toThrow("WINDOWS_TARGET_CONFLICT");
  });

  test("Windows target details are not accepted for browser runs", async () => {
    await expect(runVisualAgentCommand([...BROWSER_ARGS, "--window-title", "Grid Lab"], root))
      .rejects.toThrow("WINDOWS_TARGET_NOT_APPLICABLE");
    await expect(runVisualAgentCommand([...BROWSER_ARGS, "--region-json", "{}"], root))
      .rejects.toThrow("WINDOWS_TARGET_NOT_APPLICABLE");
    await expect(runVisualAgentCommand([...BROWSER_ARGS, "--windows"], root))
      .rejects.toThrow("WINDOWS_AUTHORIZATION_NOT_APPLICABLE");
  });

  test("model mode requires real environment configuration and never selects the baseline", async () => {
    vi.stubEnv("PLAYRANGER_MODEL_URL", "");
    vi.stubEnv("PLAYRANGER_MODEL", "");
    await expect(runVisualAgentCommand(withValue(BROWSER_ARGS, "provider", "model"), root))
      .rejects.toThrow("MODEL_NOT_CONFIGURED");
  });

  test("refuses to overwrite an existing evidence directory", async () => {
    await mkdir(join(root, "runs", "visual-agent-test"), { recursive: true });
    await expect(runVisualAgentCommand(BROWSER_ARGS, root)).rejects.toThrow("VISUAL_OUTPUT_EXISTS");
  });
});

const PROFILE_TASK = "完成三轮信号匹配，并验证每次提交只计一次分数";
const PROFILE_ARGS = [
  "visual-agent", "--game", "signal-sort", "--fixture", "duplicate-submit", "--seed", "7",
  "--arm", "vlm", "--url", "http://127.0.0.1:4317", "--output", "runs/profile-run",
];

describe("visual-agent Profile arguments", () => {
  test("parses a registered Profile run with frozen matrix budgets", () => {
    const parsed = parseVisualAgentCommandArgs(PROFILE_ARGS);
    expect(parsed).toMatchObject({
      mode: "profile",
      game: "signal-sort",
      task: PROFILE_TASK,
      fixture: "duplicate-submit",
      seed: 7,
      arm: "vlm",
      target: "browser",
      url: "http://127.0.0.1:4317/",
      output: "runs/profile-run",
      timeoutMs: 300_000,
      maxActions: 24,
      maxFrames: 200,
    });
  });

  test("accepts the legacy task only when it matches the Profile task", () => {
    expect(parseVisualAgentCommandArgs([...PROFILE_ARGS, "--task", PROFILE_TASK]).task).toBe(PROFILE_TASK);
    expect(() => parseVisualAgentCommandArgs([...PROFILE_ARGS, "--task", TASK])).toThrow("PROFILE_TASK_MISMATCH");
  });

  test.each([
    [withValue(PROFILE_ARGS, "game", "other-game"), "INVALID_VISUAL_GAME"],
    [withValue(PROFILE_ARGS, "fixture", "blocked-route"), "INVALID_VISUAL_FIXTURE"],
    [withValue(PROFILE_ARGS, "seed", "0"), "INVALID_VISUAL_SEED"],
    [withValue(PROFILE_ARGS, "seed", "10000"), "INVALID_VISUAL_SEED"],
    [withValue(PROFILE_ARGS, "arm", "model"), "INVALID_VISUAL_ARM"],
    [withValue(PROFILE_ARGS, "target", "windows"), "PROFILE_WINDOWS_NOT_SUPPORTED"],
    [["visual-agent", "--game", "signal-sort", "--fixture", "normal", "--seed", "2", "--url", "http://127.0.0.1:4317", "--output", "runs/p"], "VISUAL_ARM_REQUIRED"],
    [["visual-agent", "--fixture", "normal", "--seed", "2", "--arm", "baseline", "--url", "http://127.0.0.1:4317", "--output", "runs/p"], "VISUAL_GAME_REQUIRED"],
  ])("rejects an invalid Profile invocation: %s", async (args, code) => {
    expect(() => parseVisualAgentCommandArgs(args)).toThrow(code);
  });
});

describe("visual-matrix command arguments", () => {
  test("parses the approved matrix invocation and expands default ranges", () => {
    const defaults = parseVisualMatrixCommandArgs(["visual-matrix", "--output", "runs/matrix"]);
    expect(defaults).toMatchObject({
      output: "runs/matrix",
      resume: false,
      games: ["grid-lab", "signal-sort"],
      arms: ["baseline", "vlm"],
    });
    expect(defaults.seeds).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const parsed = parseVisualMatrixCommandArgs([
      "visual-matrix", "--output", "runs/matrix", "--games", "signal-sort,grid-lab",
      "--seeds", "1-3,5", "--providers", "vlm,baseline", "--resume", "--json",
    ]);
    expect(parsed).toMatchObject({
      output: "runs/matrix", resume: true, games: ["signal-sort", "grid-lab"],
      seeds: [1, 2, 3, 5], arms: ["vlm", "baseline"], json: true,
    });
  });

  test.each([
    [["visual-matrix"], "VISUAL_MATRIX_OUTPUT_REQUIRED"],
    [["visual-matrix", "--output", "runs/m", "--seeds", "0"], "VISUAL_MATRIX_SEEDS_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--seeds", "3-1"], "VISUAL_MATRIX_SEEDS_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--seeds", "1,1"], "VISUAL_MATRIX_SEEDS_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--seeds", "1-10000"], "VISUAL_MATRIX_SEEDS_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--games", "grid-lab,grid-lab"], "VISUAL_MATRIX_GAMES_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--providers", "baseline,baseline"], "VISUAL_MATRIX_ARMS_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--providers", "vla"], "VISUAL_MATRIX_ARMS_INVALID"],
    [["visual-matrix", "--output", "../escape"], "VISUAL_OUTPUT_INVALID"],
    [["visual-matrix", "--output", "runs/m", "--games", "grid-lab", "--games", "signal-sort"], "INVALID_DUPLICATE_FLAG"],
  ])("rejects an invalid matrix invocation: %s", (args, code) => {
    expect(() => parseVisualMatrixCommandArgs(args)).toThrow(code);
  });
});
