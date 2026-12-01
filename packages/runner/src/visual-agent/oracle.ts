import type {
  AnomalyPolicy, ExpectedVisualCue, SceneReading, Subgoal,
} from "../../../protocol/src/visual-agent.ts";

export type CueResult = {
  status: "pass" | "fail" | "unknown";
  detail: string;
  frameId: string;
};

export type OracleCheck = {
  id: string;
  status: "pass" | "fail" | "unknown" | "not-reached";
  frameIds: string[];
  detail: string;
};

export type OracleEvaluation = {
  status: "passed" | "failed" | "inconclusive";
  checks: OracleCheck[];
};

const MIN_CONFIDENCE = 0.6;

type RegionValue = number | boolean | SceneReading["player"];

function usable(reading: SceneReading | undefined): reading is SceneReading {
  return !!reading && reading.ready === true && Number.isFinite(reading.confidence)
    && reading.confidence >= MIN_CONFIDENCE;
}

function unknown(cue: ExpectedVisualCue, reading: SceneReading | undefined, detail: string): CueResult {
  return { status: "unknown", detail: `${cue.id}: ${detail}`, frameId: reading?.frameId ?? "" };
}

function result(cue: ExpectedVisualCue, reading: SceneReading, passed: boolean, detail: string): CueResult {
  return { status: passed ? "pass" : "fail", detail: `${cue.id}: ${detail}`, frameId: reading.frameId };
}

function comparable(previous: SceneReading | undefined, current: SceneReading): previous is SceneReading {
  return usable(previous) && previous.frameId !== current.frameId
    && previous.capturedAtMs < current.capturedAtMs
    && previous.binding === current.binding && previous.sceneId === current.sceneId;
}

function regionValue(reading: SceneReading, region: string): RegionValue | undefined {
  switch (region) {
    case "hud.tick": return reading.tick;
    case "hud.coins": return reading.coins;
    case "hud.key": return reading.hasKey;
    case "world.player": return reading.player;
    default: return undefined;
  }
}

function samePoint(a: SceneReading["player"], b: SceneReading["player"]): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

function sameControls(a: SceneReading, b: SceneReading): boolean {
  const keys = Object.keys(a.controls).sort();
  const otherKeys = Object.keys(b.controls).sort();
  return keys.length === otherKeys.length && keys.every((key, index) =>
    key === otherKeys[index] && samePoint(a.controls[key]!, b.controls[key]!));
}

function worldChanged(previous: SceneReading, current: SceneReading): boolean | undefined {
  if (previous.tick === null || current.tick === null || previous.coins === null || current.coins === null
    || previous.hasKey === null || current.hasKey === null
    || previous.player === null || current.player === null) return undefined;
  return previous.tick !== current.tick || previous.coins !== current.coins
    || previous.hasKey !== current.hasKey || !samePoint(previous.player, current.player)
    || !sameControls(previous, current);
}

/** Evaluate one cue only from the supplied screen reading and, for changes, its predecessor. */
export function evaluateCue(
  cue: ExpectedVisualCue, reading: SceneReading, previous?: SceneReading,
): CueResult {
  if (!usable(reading)) return unknown(cue, reading, "scene is unready, missing, or below 0.6 confidence");
  if (!Number.isFinite(cue.tolerance) || cue.tolerance < 0 || cue.tolerance > 1) {
    return unknown(cue, reading, "cue tolerance is invalid");
  }

  if (cue.predicate === "changed") {
    if (typeof cue.expected !== "boolean") return unknown(cue, reading, "changed requires a boolean expectation");
    if (!comparable(previous, reading)) return unknown(cue, reading, "no newer comparable previous frame");
    const changed = cue.region === "world.any"
      ? worldChanged(previous, reading) : regionValue(reading, cue.region) !== regionValue(previous, cue.region);
    if (changed === undefined) return unknown(cue, reading, "change evidence is missing");
    if (cue.region !== "world.any" && regionValue(reading, cue.region) === undefined) {
      return unknown(cue, reading, `unsupported region ${cue.region}`);
    }
    return result(cue, reading, changed === cue.expected,
      `observed change=${changed}, expected=${cue.expected}; previous frame ${previous.frameId}`);
  }

  const actual = regionValue(reading, cue.region);
  if (actual === undefined) return unknown(cue, reading, `unsupported region ${cue.region}`);
  if (actual === null) return unknown(cue, reading, `${cue.region} is null`);

  switch (cue.predicate) {
    case "number_equals":
      if (typeof actual !== "number" || typeof cue.expected !== "number" || !Number.isFinite(cue.expected)) {
        return unknown(cue, reading, "number_equals requires a numeric region and expectation");
      }
      return result(cue, reading, actual === cue.expected, `${cue.region}=${actual}, expected=${cue.expected}`);
    case "boolean_true":
      if (typeof actual !== "boolean" || cue.expected !== true) {
        return unknown(cue, reading, "boolean_true requires a boolean region and expected=true");
      }
      return result(cue, reading, actual === true, `${cue.region}=${actual}, expected=true`);
    case "object_at": {
      if (!actual || typeof actual !== "object" || !cue.expected || typeof cue.expected !== "object"
        || !("x" in cue.expected) || !("y" in cue.expected)
        || !Number.isFinite(cue.expected.x) || !Number.isFinite(cue.expected.y)) {
        return unknown(cue, reading, "object_at requires a visible point and numeric x/y expectation");
      }
      const distance = Math.hypot(actual.x - cue.expected.x, actual.y - cue.expected.y);
      return result(cue, reading, distance <= cue.tolerance,
        `player=(${actual.x},${actual.y}), distance=${distance}, tolerance=${cue.tolerance}`);
    }
    case "text_contains": {
      if (typeof cue.expected !== "string" || (typeof actual !== "number" && typeof actual !== "boolean")) {
        return unknown(cue, reading, "text_contains requires a scalar HUD reading and string expectation");
      }
      const text = String(actual);
      return result(cue, reading, text.includes(cue.expected), `${cue.region} text=${JSON.stringify(text)}`);
    }
    default:
      return unknown(cue, reading, "unsupported predicate");
  }
}

function orderedReliable(readings: readonly SceneReading[]): { readings: SceneReading[]; rejected: string[] } {
  const accepted: SceneReading[] = [];
  const rejected: string[] = [];
  const ids = new Set<string>();
  for (const reading of readings) {
    if (!reading || !usable(reading) || ids.has(reading.frameId)
      || (accepted.length > 0 && (reading.capturedAtMs <= accepted.at(-1)!.capturedAtMs
        || reading.binding !== accepted[0]!.binding || reading.sceneId !== accepted[0]!.sceneId))) {
      rejected.push(reading?.frameId ?? "");
      continue;
    }
    ids.add(reading.frameId);
    accepted.push(reading);
  }
  return { readings: accepted, rejected };
}

function check(
  id: string, status: OracleCheck["status"], frameIds: readonly string[], detail: string,
): OracleCheck {
  return { id, status, frameIds: [...new Set(frameIds.filter(Boolean))], detail };
}

function evaluation(checks: OracleCheck[]): OracleEvaluation {
  const status = checks.some(item => item.status === "fail") ? "failed"
    : checks.every(item => item.status === "pass") ? "passed" : "inconclusive";
  return { status, checks };
}

/** A cue may be satisfied later in the sequence; a reliable uncontradicted match wins. */
export function evaluateSubgoal(goal: Subgoal, readings: readonly SceneReading[]): OracleEvaluation {
  const ordered = orderedReliable(readings).readings;
  const checks = goal.expected.map(cue => {
    if (readings.length === 0) return check(cue.id, "not-reached", [], "no scene readings were supplied");
    if (ordered.length === 0) {
      return check(cue.id, "unknown", readings.map(item => item?.frameId ?? ""), "no usable ordered screen evidence");
    }
    let failed: CueResult | undefined;
    let uncertain: CueResult | undefined;
    for (let index = 0; index < ordered.length; index++) {
      const current = ordered[index]!;
      const prior = index > 0 ? ordered[index - 1] : undefined;
      const outcome = evaluateCue(cue, current, prior);
      if (outcome.status === "pass") {
        const frameIds = cue.predicate === "changed" && prior ? [prior.frameId, current.frameId] : [current.frameId];
        return check(cue.id, "pass", frameIds, outcome.detail);
      }
      if (outcome.status === "fail") failed = outcome;
      else uncertain = outcome;
    }
    const outcome = failed ?? uncertain!;
    return check(cue.id, failed ? "fail" : "unknown", ordered.map(item => item.frameId), outcome.detail);
  });
  return evaluation(checks);
}

function actionTickAdvanced(previous: SceneReading, current: SceneReading): boolean | undefined {
  return previous.tick === null || current.tick === null ? undefined : current.tick > previous.tick;
}

/**
 * Evaluate the fixed visual reward sequence. Ticks are the only action evidence in this
 * interface: reward transitions must advance time, and the two interactions exactly one tick.
 */
export function evaluateRewardOnce(readings: readonly SceneReading[]): OracleEvaluation {
  const ordered = orderedReliable(readings).readings;
  const checks: OracleCheck[] = [];
  const initial = readings[0];
  if (!usable(initial)) {
    checks.push(check("initial-coins", "unknown", readings.map(item => item?.frameId ?? ""),
      "no usable initial screen evidence"));
  } else if (initial.coins === null || initial.hasKey === null || initial.tick === null || initial.player === null) {
    checks.push(check("initial-coins", "unknown", [initial.frameId], "initial coins, key, tick, or player is missing"));
  } else {
    const passed = initial.coins === 0 && initial.hasKey === false;
    checks.push(check("initial-coins", passed ? "pass" : "fail", [initial.frameId], passed
      ? "visible initial coins=0 and hasKey=false"
      : `visible initial coins=${initial.coins}, hasKey=${initial.hasKey}; expected coins=0 and hasKey=false`));
  }

  let keyIndex = -1;
  let keyUnknown: string | undefined;
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    if (previous.hasKey !== false || current.hasKey !== true) continue;
    const ids = [previous.frameId, current.frameId];
    if (previous.coins === null || current.coins === null || previous.tick === null || current.tick === null) {
      keyUnknown = "key acquisition lacks coin or tick evidence";
      continue;
    }
    if (previous.coins !== 0 || current.coins !== 0) {
      checks.push(check("key-at-zero-coins", "fail", ids,
        `key acquisition observed with coins ${previous.coins} -> ${current.coins}, expected 0 -> 0`));
      keyIndex = index;
      break;
    }
    const advanced = actionTickAdvanced(previous, current);
    if (advanced === undefined || current.tick !== previous.tick + 1) {
      keyUnknown = "key acquisition lacks exactly one advancing visible tick; intervening action evidence is missing";
      continue;
    }
    checks.push(check("key-at-zero-coins", "pass", ids,
      `key acquired with coins 0 -> 0 and tick ${previous.tick} -> ${current.tick}`));
    keyIndex = index;
    break;
  }
  if (!checks.some(item => item.id === "key-at-zero-coins")) {
    checks.push(check("key-at-zero-coins", keyUnknown ? "unknown" : "not-reached", [],
      keyUnknown ?? "no visible false -> true key acquisition while coins remained 0"));
  }

  let firstIndex = -1;
  if (keyIndex >= 0 && checks.find(item => item.id === "key-at-zero-coins")?.status === "pass") {
    let unknownReward: string | undefined;
    for (let index = keyIndex + 1; index < ordered.length; index++) {
      const previous = ordered[index - 1]!;
      const current = ordered[index]!;
      if (previous.coins === null || current.coins === null) {
        unknownReward = "first reward coin evidence is missing";
        continue;
      }
      if (current.coins === previous.coins) continue;
      if (previous.coins !== 0 || current.coins === 0) continue;
      const ids = [previous.frameId, current.frameId];
      if (previous.tick === null || current.tick === null || previous.player === null || current.player === null
        || previous.hasKey !== true || current.hasKey !== true || !samePoint(previous.player, current.player)
        || !actionTickAdvanced(previous, current)) {
        unknownReward = "first reward lacks key, stationary-player, or advancing-tick evidence";
        continue;
      }
      const passed = current.coins === 10 || current.coins === 15;
      checks.push(check("first-reward", passed ? "pass" : "fail", ids, passed
        ? `first interaction visible coins 0 -> ${current.coins} with tick ${previous.tick} -> ${current.tick}`
        : `REWARD_ASSERTION_FAILED: first interaction visible coins 0 -> ${current.coins}, expected 0 -> 10 or 0 -> 15`));
      firstIndex = index;
      break;
    }
    if (firstIndex < 0) checks.push(check("first-reward", unknownReward ? "unknown" : "not-reached", [],
      unknownReward ?? "no visible first reward transition after key acquisition"));
  } else {
    checks.push(check("first-reward", "not-reached", [], "first reward cannot be evaluated without key preconditions"));
  }

  if (firstIndex >= 0 && checks.find(item => item.id === "first-reward")?.status === "pass") {
    const first = ordered[firstIndex]!;
    const firstCoins = first.coins!; // A passing first-reward check requires visible coins.
    const firstTick = first.tick!; // A passing first-reward check requires a visible tick.
    let evaluated = false;
    let sawNewerFrame = false;
    for (let index = firstIndex + 1; index < ordered.length; index++) {
      const current = ordered[index]!;
      sawNewerFrame = true;
      const ids = [first.frameId, current.frameId];
      if (current.tick === firstTick) continue;
      if (current.tick !== firstTick + 1 || current.hasKey !== true || !samePoint(current.player, first.player)) {
        checks.push(check("repeat-reward", "unknown", ids,
          `second interaction lacks exactly one tick, retained key, or stationary-player evidence (tick ${firstTick} -> ${current.tick})`));
        evaluated = true;
        break;
      }
      const passed = current.coins === firstCoins;
      const detail = current.coins === firstCoins * 2
        ? `REWARD_REPEATED: second interaction added ${firstCoins} again (${firstCoins} -> ${current.coins})`
        : passed ? `second interaction kept coins at ${current.coins} with tick ${firstTick} -> ${current.tick}`
          : `REWARD_ASSERTION_FAILED: second interaction changed coins ${firstCoins} -> ${current.coins}`;
      checks.push(check("repeat-reward", passed ? "pass" : "fail", ids, detail));
      evaluated = true;
      break;
    }
    if (!evaluated) checks.push(check("repeat-reward", sawNewerFrame ? "unknown" : "not-reached",
      sawNewerFrame ? ordered.slice(firstIndex + 1).map(item => item.frameId) : [first.frameId],
      sawNewerFrame ? "newer frames exist but no advancing second-interaction tick is visible"
        : "no newer screen reading confirms the second interaction"));
  } else {
    checks.push(check("repeat-reward", "not-reached", [], "second reward cannot be evaluated without a passing first reward"));
  }

  return evaluation(checks);
}

export function applyAnomalyPolicy(
  policy: AnomalyPolicy, retryCount: number, hasEvidence: boolean,
): { action: "retry" | "skip" | "terminate"; reason: string } {
  if (policy.action === "skip") return { action: "skip", reason: `${policy.anomaly}: policy explicitly skips` };
  if (policy.action === "terminate") return { action: "terminate", reason: `${policy.anomaly}: policy explicitly terminates` };
  if (!hasEvidence) return { action: "skip", reason: `${policy.anomaly}: no evidence supports a safe retry` };
  if (retryCount >= policy.maxRetries) {
    return { action: "terminate", reason: `${policy.anomaly}: retry limit ${policy.maxRetries} reached` };
  }
  return { action: "retry", reason: `${policy.anomaly}: retry ${retryCount + 1}/${policy.maxRetries} has evidence` };
}
