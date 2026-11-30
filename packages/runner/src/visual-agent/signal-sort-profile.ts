import { createHash, randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { SubgoalSchema, VisualActionSchema, type SceneReading, type Subgoal, type VisualAction } from "../../../protocol/src/visual-agent.ts";
import { BrowserInputDriver, type PlaywrightPageLike } from "./input.ts";
import { FrameSampler, type FrameCapture } from "./frame-source.ts";
import type { OracleEvaluation } from "./oracle.ts";
import { screenshotPng } from "./page-capture.ts";
import { decodePng } from "./png.ts";
import type { VisualPlanner, VisualMemoryLike, VisualPlan } from "./planner.ts";
import { registerGameProfile, type AuthorizedVisualAction, type GameProfile, type SeedPlan } from "./profile.ts";
import type { VisualRuntimeTarget } from "./runtime.ts";
import { createSeededRandom, sha256Json } from "./seed.ts";
import { readSignalSortFrame, SIGNAL_SORT_PROFILE } from "./signal-sort-perception.ts";

const FIXTURES = ["normal", "duplicate-submit"] as const;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const BROWSER_TIMEOUT_MS = 30_000;
const MAX_CAPTURE_TIMEOUT_MS = 2000;

function seedPlan(seed: number, fixture: string): SeedPlan {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 9999) throw new Error("VISUAL_SEED_INVALID");
  if (!FIXTURES.includes(fixture as never)) throw new Error("VISUAL_FIXTURE_INVALID");
  const random = createSeededRandom(seed);
  const sequence = Array.from({ length: 3 }, () => random() < .5 ? "blue" : "red");
  const layout = { sequence };
  return {
    gameId: "signal-sort", profileVersion: "signal-sort-v1", seed, fixture,
    layoutSha256: sha256Json(layout), layout,
  };
}

function subgoal(id: string, description: string, parentId: string | null): Subgoal {
  return SubgoalSchema.parse({ id, description, expected: [], status: "pending", attempts: 0, maxAttempts: 6, parentId });
}

function incomplete(subgoalId: string, reason: string): VisualPlan {
  return { subgoalId, action: null, reason, complete: false };
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export class SignalSortRulePlanner implements VisualPlanner {
  private lastIssuedTick: number | null = null;
  private finalRepeatTick: number | null = null;
  private finalRepeatCoins: number | null = null;
  private terminal: VisualPlan | null = null;

  async plan(reading: SceneReading, _memory: VisualMemoryLike, signal?: AbortSignal): Promise<VisualPlan> {
    if (signal?.aborted) throw abortReason(signal);
    if (this.terminal) return this.terminal;
    const id = `round-${reading.round ?? "unknown"}`;
    if (!reading.ready || reading.confidence < .6 || reading.round === null || reading.round === undefined
      || reading.round < 1 || reading.round > 3 || reading.signal === null || reading.signal === undefined
      || reading.resolved === null || reading.resolved === undefined
      || reading.selected === undefined
      || reading.coins === null || reading.tick === null) {
      return incomplete(id, "VISUAL_EVIDENCE_NOT_READY: signal, round, score, tick, selection, and resolution must be visible");
    }
    if (reading.tick === this.lastIssuedTick) {
      return incomplete(id, "WAITING_FOR_NEW_TICK: repeated reading cannot authorize another action");
    }
    if (reading.round === 3 && reading.resolved && this.finalRepeatTick !== null) {
      if (reading.tick !== this.finalRepeatTick + 1) {
        return incomplete(id, "INTERACTION_NOT_OBSERVED: final repeat submit lacks exactly one advancing tick");
      }
      if (reading.coins === this.finalRepeatCoins) {
        this.terminal = {
          subgoalId: id, action: null, complete: true,
          reason: `SIGNAL_SORT_NORMAL_VERIFIED: three rounds completed and final repeat submit kept score at ${reading.coins}`,
        };
        return this.terminal;
      }
      if (reading.coins !== null && this.finalRepeatCoins !== null && reading.coins > this.finalRepeatCoins) {
        this.terminal = {
          subgoalId: id, action: null, complete: false,
          reason: `REWARD_REPEATED: DUPLICATE_SUBMIT_REWARDED: final repeat submit changed score ${this.finalRepeatCoins} -> ${reading.coins}`,
        };
        return this.terminal;
      }
      return incomplete(id, "SCORE_ASSERTION_FAILED: final repeat submit changed score unexpectedly");
    }

    let controlId: "select-blue" | "select-red" | "submit";
    let reason: string;
    if (reading.selected !== reading.signal) {
      controlId = `select-${reading.signal}`;
      reason = `Select the visible ${reading.signal} signal`;
    } else if (!reading.resolved) {
      controlId = "submit";
      reason = "Submit the matching visible signal once";
    } else if (reading.round < 3) {
      controlId = "submit";
      reason = "Submit the resolved round once more to advance";
    } else {
      controlId = "submit";
      reason = "Submit the final resolved round once more to verify no duplicate score";
      this.finalRepeatTick = reading.tick;
      this.finalRepeatCoins = reading.coins;
    }
    const control = reading.controls[controlId];
    if (!control) return incomplete(id, `INTERACT_CONTROL_UNKNOWN: ${controlId} is not visible`);
    this.lastIssuedTick = reading.tick;
    return {
      subgoalId: id,
      action: { kind: "pointer", x: control.x, y: control.y, button: "left", durationMs: 80 },
      reason, complete: false,
    };
  }
}

export function authorizeSignalSortAction(action: VisualAction, reading: SceneReading): AuthorizedVisualAction {
  const parsed = VisualActionSchema.safeParse(action);
  if (!parsed.success) throw new Error("ILLEGAL_VISUAL_ACTION: invalid action schema");
  if (!reading.ready || reading.confidence < .6) throw new Error("ILLEGAL_VISUAL_ACTION: scene evidence is not ready");
  if (parsed.data.kind !== "pointer" || parsed.data.button !== "left") {
    throw new Error("ILLEGAL_VISUAL_ACTION: Signal Sort accepts left pointer clicks only");
  }
  const pointer = parsed.data;
  const candidates = Object.entries(reading.controls)
    .map(([controlId, point]) => ({ controlId, point, distance: Math.hypot(point.x - pointer.x, point.y - pointer.y) }))
    .filter(candidate => candidate.distance <= 36)
    .sort((left, right) => left.distance - right.distance);
  const control = candidates[0];
  if (!control) throw new Error("UNKNOWN_VISUAL_CONTROL: pointer is outside every visible Agent control");
  return {
    action: { ...parsed.data, x: control.point.x, y: control.point.y },
    controlId: control.controlId,
  };
}

function usable(reading: SceneReading | undefined): reading is SceneReading {
  return !!reading && reading.ready && reading.confidence >= .6 && reading.sceneId === "signal-sort";
}

function ordered(readings: readonly SceneReading[]): SceneReading[] {
  const accepted: SceneReading[] = [];
  const ids = new Set<string>();
  for (const reading of readings) {
    if (!usable(reading) || ids.has(reading.frameId)
      || accepted.length > 0 && (reading.capturedAtMs <= accepted.at(-1)!.capturedAtMs || reading.binding !== accepted[0]!.binding)) continue;
    ids.add(reading.frameId);
    accepted.push(reading);
  }
  return accepted;
}

function check(id: string, status: OracleEvaluation["checks"][number]["status"], frameIds: readonly string[], detail: string): OracleEvaluation["checks"][number] {
  return { id, status, frameIds: [...new Set(frameIds)], detail };
}

export function evaluateSignalSort(readings: readonly SceneReading[]): OracleEvaluation {
  const frames = ordered(readings);
  const checks: OracleEvaluation["checks"] = [];
  const initial = frames[0];
  if (!initial) return { status: "inconclusive", checks: [check("initial-state", "unknown", [], "no usable screen evidence")] };
  const initialPass = initial.round === 1 && initial.coins === 0 && initial.resolved === false;
  checks.push(check("initial-state", initialPass ? "pass" : "fail", [initial.frameId], initialPass
    ? "visible initial round=1, score=0, unresolved"
    : `visible initial round=${initial.round}, score=${initial.coins}, resolved=${initial.resolved}`));

  for (let round = 1; round <= 3; round++) {
    const firstIndex = frames.findIndex((item, index) => index > 0 && item.round === round && item.resolved === true
      && item.signal !== null && item.signal !== undefined && item.selected === item.signal
      && item.coins !== null && item.tick !== null);
    if (firstIndex < 0) {
      checks.push(check(`round-${round}-first-submit`, "not-reached", [], `no visible resolved matching submit for round ${round}`));
      checks.push(check(`round-${round}-repeat-submit`, "not-reached", [], `round ${round} repeat cannot be evaluated without a first submit`));
      continue;
    }
    const first = frames[firstIndex]!;
    const firstTick = first.tick!;
    const firstCoins = first.coins!;
    const previous = frames[firstIndex - 1]!;
    const scoreAnchor = frames.slice(0, firstIndex).findLast(item => item.coins !== null);
    const previousCoins = scoreAnchor?.coins ?? null;
    const firstPass = previous.round === round && previous.resolved === false && previous.selected === first.signal
      && previousCoins !== null && first.coins === previousCoins + 1 && previous.tick !== null && first.tick === previous.tick + 1;
    checks.push(check(`round-${round}-first-submit`, firstPass ? "pass" : "fail", [previous.frameId, first.frameId], firstPass
      ? `round ${round} first submit score ${previousCoins} -> ${first.coins} with tick ${previous.tick} -> ${first.tick}`
      : `round ${round} first submit lacks matching selection, exactly one tick, or score +1 evidence`));

    let repeatIndex = -1;
    for (let index = firstIndex + 1; index < frames.length; index++) {
      const candidate = frames[index]!;
      if (candidate.tick !== null && candidate.tick > firstTick) {
        repeatIndex = index;
        break;
      }
    }
    if (repeatIndex < 0) {
      checks.push(check(`round-${round}-repeat-submit`, "unknown", [first.frameId], "newer frames exist but no advancing repeat-submit tick is visible"));
      continue;
    }
    const repeat = frames[repeatIndex]!;
    const ids = [first.frameId, repeat.frameId];
    if (repeat.tick !== firstTick + 1 || repeat.coins === null) {
      checks.push(check(`round-${round}-repeat-submit`, "unknown", ids, "repeat submit lacks exactly one tick or visible score"));
      continue;
    }
    const geometryPass = round < 3
      ? repeat.round === round + 1 && repeat.resolved === false && repeat.selected === null
      : repeat.round === 3 && repeat.resolved === true;
    if (!geometryPass) {
      checks.push(check(`round-${round}-repeat-submit`, "fail", ids, `round ${round} repeat submit did not produce the expected visible round state`));
    } else if (repeat.coins > firstCoins) {
      checks.push(check(`round-${round}-repeat-submit`, "fail", ids,
        `DUPLICATE_SUBMIT_REWARDED: round ${round} repeat submit score ${firstCoins} -> ${repeat.coins}`));
    } else if (repeat.coins === firstCoins) {
      checks.push(check(`round-${round}-repeat-submit`, "pass", ids,
        `round ${round} repeat submit kept score at ${repeat.coins} with tick ${first.tick} -> ${repeat.tick}`));
    } else {
      checks.push(check(`round-${round}-repeat-submit`, "fail", ids,
        `SCORE_ASSERTION_FAILED: round ${round} repeat submit score ${firstCoins} -> ${repeat.coins}`));
    }
  }
  return {
    status: checks.some(item => item.status === "fail") ? "failed" : checks.every(item => item.status === "pass") ? "passed" : "inconclusive",
    checks,
  };
}

async function captureReady(signal: AbortSignal | undefined, capture: (timeoutMs: number) => Promise<FrameCapture>, binding: string): Promise<void> {
  const deadline = Date.now() + BROWSER_TIMEOUT_MS;
  let hash: string | null = null;
  let stable = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw abortReason(signal);
    const shot = await capture(MAX_CAPTURE_TIMEOUT_MS);
    const image = decodePng(shot.png);
    const reading = readSignalSortFrame({
      id: "readiness", binding, capturedAtMs: Date.now(), width: shot.width, height: shot.height,
      sha256: "0".repeat(64), png: new Uint8Array(shot.png),
    }, image);
    const nextHash = createHash("sha256").update(shot.png).digest("hex");
    stable = reading.ready && nextHash === hash ? stable + 1 : reading.ready ? 1 : 0;
    hash = reading.ready ? nextHash : null;
    if (stable >= 3) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (signal?.aborted) throw abortReason(signal);
      const finalShot = await capture(MAX_CAPTURE_TIMEOUT_MS);
      const final = readSignalSortFrame({
        id: "readiness-final", binding, capturedAtMs: Date.now(), width: finalShot.width, height: finalShot.height,
        sha256: "0".repeat(64), png: new Uint8Array(finalShot.png),
      }, decodePng(finalShot.png));
      if (final.ready) return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("VISUAL_TARGET_NOT_READY");
}

async function openTarget(options: { baseUrl: string; seedPlan: SeedPlan; signal?: AbortSignal; browserChannel?: string; headed?: boolean }): Promise<VisualRuntimeTarget> {
  const url = new URL(options.baseUrl);
  if (url.protocol !== "http:" || !LOCAL_HOSTS.has(url.hostname)) throw new Error("VISUAL_TARGET_URL_INVALID");
  url.searchParams.set("visual", "1");
  url.searchParams.set("scenario", options.seedPlan.fixture);
  url.searchParams.set("seed", String(options.seedPlan.seed));
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ channel: options.browserChannel ?? "msedge", headless: !options.headed, timeout: BROWSER_TIMEOUT_MS });
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({ viewport: SIGNAL_SORT_PROFILE.viewport, deviceScaleFactor: 1, serviceWorkers: "block", acceptDownloads: false });
    const page = await context.newPage();
    await page.goto(url.toString(), { waitUntil: "commit", timeout: BROWSER_TIMEOUT_MS });
    const binding = `signal-sort-browser:${randomUUID()}`;
    const capture = async (timeoutMs: number): Promise<FrameCapture> => {
      if (options.signal?.aborted) throw abortReason(options.signal);
      const png = await screenshotPng(page, Math.min(MAX_CAPTURE_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs))));
      const decoded = decodePng(png);
      if (decoded.width !== SIGNAL_SORT_PROFILE.viewport.width || decoded.height !== SIGNAL_SORT_PROFILE.viewport.height) throw new Error("FRAME_LAYOUT_MISMATCH");
      return { png, width: decoded.width, height: decoded.height };
    };
    await captureReady(options.signal, capture, binding);
    const sampler = new FrameSampler({ binding, capture });
    const input = new BrowserInputDriver({
      keyboard: { down: key => page.keyboard.down(key), up: key => page.keyboard.up(key), press: key => page.keyboard.press(key) },
      mouse: {
        move: (x, y) => page.mouse.move(x, y), down: button => page.mouse.down({ button }),
        up: button => page.mouse.up({ button }), click: (x, y) => page.mouse.click(x, y),
      },
    } satisfies PlaywrightPageLike);
    const ownedContext = context;
    let closing: Promise<void> | undefined;
    return {
      binding, sampler, input,
      close: () => {
        closing ??= (async () => {
          let firstError: unknown;
          try { await ownedContext.close(); } catch (error) { firstError ??= error; }
          try { await browser.close(); } catch (error) { firstError ??= error; }
          if (firstError !== undefined) throw firstError;
        })();
        return closing;
      },
    };
  } catch (error) {
    let closeError: unknown;
    try { await context?.close(); } catch (closeFailure) { closeError = closeFailure; }
    try { await browser.close(); } catch (closeFailure) { closeError ??= closeFailure; }
    if (closeError !== undefined) throw new AggregateError([error, closeError], "VISUAL_TARGET_CLOSE_FAILED");
    throw error;
  }
}

export const SIGNAL_SORT_GAME_PROFILE: GameProfile = {
  id: "signal-sort", version: "signal-sort-v1", title: "Signal Sort",
  task: "完成三轮信号匹配，并验证每次提交只计一次分数",
  fixtures: FIXTURES, viewport: SIGNAL_SORT_PROFILE.viewport,
  limitations: [
    "Signal Sort perception is calibrated for 1440x1050 at DPR 1.",
    "Only the visible signal, round, score, tick, selection lamps, resolution indicator, and three Agent controls are read; restart is excluded.",
  ],
  seedPlan,
  openTarget,
  readFrame: readSignalSortFrame,
  createSubgoals: () => [
    subgoal("root", "完成三轮信号匹配并验证重复提交不重复计分", null),
    subgoal("round-1", "完成第一轮信号匹配与重复提交验证", "root"),
    subgoal("round-2", "完成第二轮信号匹配与重复提交验证", "root"),
    subgoal("round-3", "完成第三轮信号匹配与重复提交验证", "root"),
  ],
  createRulePlanner: () => new SignalSortRulePlanner(),
  authorizeAction: authorizeSignalSortAction,
  evaluate: evaluateSignalSort,
  describeBranch(reading) {
    return `round-${reading.round ?? "unknown"}:${reading.signal ?? "unknown"}:selected-${reading.selected ?? "none"}:resolved-${reading.resolved ?? "unknown"}:score-${reading.coins ?? "unknown"}`;
  },
};

registerGameProfile(SIGNAL_SORT_GAME_PROFILE);
