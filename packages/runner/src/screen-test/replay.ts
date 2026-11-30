import { setTimeout as sleepTimer } from "node:timers/promises";
import type { Fixture, Reading, ScreenAction, ScreenTarget } from "./contract.ts";

type Status = "PASS" | "FAIL" | "INCONCLUSIVE" | "STOPPED";
type Phase = "prepared" | "dispatched" | "rejected" | "unknown" | "observed" | "stopped";
export type ActionEvent = {
  phase: Phase; sequence: number; atMs: number; utc: string;
  action?: ScreenAction; frameIds?: number[]; reason?: string;
  observed?: Pick<Reading, "player" | "tick" | "coins" | "hasKey">;
};
export type Check = { id: string; status: "pass" | "fail" | "unknown" | "not-reached"; frameIds: number[]; sequence: number; actual?: number | boolean };
export type ReplayResult = {
  status: Status; reason: string; checks: Check[]; actions: number; elapsedMs: number;
  frameAgesMs: number[]; sampleIntervalsMs: number[];
};
export interface EvidenceSink {
  action(event: ActionEvent): Promise<void>;
  frame(reading: Reading): Promise<void>;
}
export interface ReplayOptions {
  signal: AbortSignal;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxActions?: number;
  fixture?: Fixture;
}

const movements = ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowUp", "ArrowDown"] as const;
const checkIds = ["initial", "key", "chest-position", "first-reward", "repeat-reward"];
const observed = ({ player, tick, coins, hasKey }: Reading) => ({ player, tick, coins, hasKey });
const samePoint = (a: Reading["player"], b: Reading["player"]) => a?.x === b?.x && a?.y === b?.y;
class End extends Error {
  constructor(readonly status: Status, readonly reason: string) { super(reason); }
}

export async function runReplay(target: ScreenTarget, evidence: EvidenceSink, options: ReplayOptions): Promise<ReplayResult> {
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? ((ms: number) => sleepTimer(ms, undefined, { signal: options.signal }));
  const start = now();
  const binding = target.binding();
  const deadline = start + 60_000;
  const maxActions = Math.min(24, options.maxActions ?? 24);
  const frameAgesMs: number[] = [];
  const sampleIntervalsMs: number[] = [];
  const checks: Check[] = checkIds.map(id => ({ id, status: "not-reached", frameIds: [], sequence: 0 }));
  let sequence = 0;
  let actions = 0;
  let lastCapture = -Infinity;
  let lastFrameId = 0;
  let lastDispatch = -Infinity;
  let latest: Reading | null = null;

  const stop = (reason: string): never => { throw new End("STOPPED", reason); };
  const uncertain = (reason: string): never => { throw new End("INCONCLUSIVE", reason); };
  const live = () => {
    if (options.signal.aborted) stop("CANCELLED");
    if (!binding || target.binding() !== binding) stop("TARGET_LOST");
    if (now() >= deadline) stop("TIME_BUDGET");
  };
  const fresh = (frame: Reading) => frame.binding === binding && now() - frame.startedAt >= 0 && now() - frame.startedAt <= 750;
  const event = (phase: Phase, fields: Partial<ActionEvent> = {}) =>
    evidence.action({ phase, sequence, atMs: now() - start, utc: new Date().toISOString(), ...fields });

  async function capture(until: number, phase: "setup" | "play") {
    live();
    const wait = Math.min(until - now(), lastCapture + 250 - now());
    if (wait > 0) await sleep(wait);
    live();
    if (now() >= until) return null;
    const started = now();
    if (Number.isFinite(lastCapture)) sampleIntervalsMs.push(started - lastCapture);
    lastCapture = started;
    const frame = await target.capture(Math.min(until, deadline) - started, phase);
    live();
    if (frame.id <= lastFrameId || frame.startedAt < started || !fresh(frame)) return null;
    lastFrameId = frame.id;
    latest = frame;
    return frame;
  }

  async function sample(
    after: number, accept: (frame: Reading) => boolean,
    reason: string, phase: "setup" | "play" = "play",
  ): Promise<[Reading, Reading]> {
    const until = Math.min(now() + 2000, deadline);
    let first: Reading | null = null;
    while (now() < until) {
      const next = await capture(until, phase);
      if (!next || next.startedAt <= after || !accept(next)) { first = null; continue; }
      // A pending input needs a new frame, not a matching stale observation.
      if (first && JSON.stringify(observed(first)) === JSON.stringify(observed(next))) return [first, next];
      first = next;
    }
    return uncertain(reason);
  }

  async function send(action: ScreenAction, frame: Reading) {
    sequence++;
    const fields = { action, frameIds: [frame.id] };
    const guard = () => {
      live();
      if (actions >= maxActions) stop("ACTION_BUDGET");
      if (!fresh(frame)) stop("STALE_INPUT_FRAME");
      if (action.kind === "click" && !frame.controls[action.control]) stop("CONTROL_NOT_VISIBLE");
    };
    let dispatched = false;
    try {
      const wait = lastDispatch + 250 - now();
      if (wait > 0) await sleep(wait);
      guard();
      await evidence.frame(frame);
      await event("prepared", fields);
      guard();
      lastDispatch = now();
      frameAgesMs.push(lastDispatch - frame.startedAt);
      dispatched = true;
      actions++;
      await target.dispatch(action, frame, options.signal);
      await event("dispatched", fields);
      live();
      return lastDispatch;
    } catch (error) {
      await event(dispatched ? "unknown" : "rejected", { ...fields, reason: error instanceof End ? error.reason : "INPUT_OR_EVIDENCE_ERROR" });
      throw error;
    }
  }

  async function record(index: number, status: Check["status"], pair: [Reading, Reading], actual?: number | boolean) {
    await evidence.frame(pair[0]);
    await evidence.frame(pair[1]);
    checks[index] = { id: checkIds[index]!, status, frameIds: pair.map(frame => frame.id), sequence, actual };
  }

  const complete = (frame: Reading) => frame.ready && !!frame.player && frame.tick !== null && frame.coins !== null && frame.hasKey !== null;
  async function feedback(previous: Reading, dispatchedAt: number) {
    let acknowledged = false;
    try {
      const pair = await sample(dispatchedAt, frame => {
        if (!frame.ready || frame.tick !== previous.tick! + 1) return false;
        acknowledged = true;
        return complete(frame);
      }, "ACTION_NOT_OBSERVED");
      await event("observed", { frameIds: pair.map(frame => frame.id), observed: observed(pair[1]) });
      return pair;
    } catch (error) {
      if (acknowledged && error instanceof End && error.status === "INCONCLUSIVE") return uncertain("VISUAL_EVIDENCE_MISSING");
      throw error;
    }
  }

  let status: Status = "PASS";
  let reason = "REWARD_ONCE";
  try {
    if (options.fixture) {
      let [, setup] = await sample(-Infinity, frame => frame.ready && !!frame.fixture, "FIXTURE_NOT_VISIBLE", "setup");
      if (setup.fixture !== options.fixture) {
        const keys: ScreenAction[] = [
          { kind: "click", control: "scenario" }, { kind: "key", key: "Home" },
          ...Array.from({ length: options.fixture === "normal" ? 1 : options.fixture === "blocked-route" ? 2 : 0 },
            (): ScreenAction => ({ kind: "key", key: "ArrowDown" })),
          { kind: "key", key: "Enter" }, { kind: "click", control: "focus" },
        ];
        for (const action of keys) {
          const at = await send(action, setup);
          [, setup] = await sample(at, frame => frame.ready, "FIXTURE_NOT_VISIBLE", "setup");
        }
        if (setup.fixture !== options.fixture) uncertain("FIXTURE_NOT_CONFIRMED");
      }
    }
    const initial = await sample(-Infinity, complete, "INITIAL_FRAME_MISSING");
    let previous = initial[1];
    if (previous.coins !== 0 || previous.tick !== 0 || previous.hasKey !== false || !samePoint(previous.player, { x: 1, y: 3 })) {
      await record(0, "unknown", initial);
      uncertain("INITIAL_STATE_UNCONFIRMED");
    }
    await record(0, "pass", initial, 0);
    let blocked = 0;
    for (const [index, key] of movements.entries()) {
      const pair = await feedback(previous, await send({ kind: "key", key }, previous));
      const next = pair[1];
      const from = previous.player!;
      const expected = { x: from.x + Number(key === "ArrowRight"), y: from.y + Number(key === "ArrowDown") - Number(key === "ArrowUp") };
      if (samePoint(next.player, from)) {
        await evidence.frame(pair[0]);
        await evidence.frame(pair[1]);
        if (++blocked === 3) uncertain("NO_PROGRESS");
        if (movements[index + 1] !== key) uncertain("MOVE_NOT_OBSERVED");
      } else if (!samePoint(next.player, expected)) {
        uncertain("UNEXPECTED_POSITION");
      } else {
        blocked = 0;
      }
      if (index === 5) {
        const keySeen = next.hasKey === true && next.coins === 0;
        await record(1, keySeen ? "pass" : "unknown", pair, next.hasKey ?? undefined);
        if (!keySeen) uncertain("KEY_NOT_CONFIRMED");
      }
      if (index === 6) {
        const atChest = samePoint(next.player, { x: 6, y: 3 });
        await record(2, atChest ? "pass" : "unknown", pair, atChest);
        if (!atChest) uncertain("CHEST_NOT_REACHED");
      }
      previous = next;
    }
    for (const index of [3, 4]) {
      let pair: [Reading, Reading];
      try {
        pair = await feedback(previous, await send({ kind: "click", control: "interact" }, previous));
      } catch (error) {
        if (error instanceof End && error.status === "INCONCLUSIVE") {
          checks[index] = { id: checkIds[index]!, status: "unknown", frameIds: latest ? [(latest as Reading).id] : [], sequence };
        }
        throw error;
      }
      const current = pair[1];
      if (!samePoint(current.player, previous.player) || !current.hasKey) {
        await record(index, "unknown", pair);
        uncertain("INTERACTION_PRECONDITION_LOST");
      }
      const delta = current.coins! - previous.coins!;
      const passed = index === 3 ? delta === 15 : delta === 0;
      await record(index, passed ? "pass" : "fail", pair, delta);
      if (!passed) throw new End("FAIL", index === 4 && delta === 15 ? "REWARD_REPEATED" : "REWARD_ASSERTION_FAILED");
      previous = current;
    }
    live();
  } catch (error) {
    status = error instanceof End ? error.status : "STOPPED";
    reason = error instanceof End ? error.reason : options.signal.aborted ? "CANCELLED" : "INPUT_OR_EVIDENCE_ERROR";
  }
  try {
    if (latest) await evidence.frame(latest);
    await event("stopped", { reason });
  } catch {
    status = "STOPPED";
    reason = "EVIDENCE_WRITE_FAILED";
  } finally {
    try { await target.close(); }
    catch { status = "STOPPED"; reason = "TARGET_CLOSE_FAILED"; }
  }
  return { status, reason, checks, actions, elapsedMs: now() - start, frameAgesMs, sampleIntervalsMs };
}
