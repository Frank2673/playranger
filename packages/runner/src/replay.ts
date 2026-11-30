import { ActionSchema, canonical, type EpisodeResult, type GameState, type Snapshot, type StepRecord } from "../../protocol/src/index.ts";
import { GameSession } from "../../sdk-web/src/index.ts";
import { verifyTransition } from "./oracle.ts";

export interface ReplayResult {
  mode: "same-build" | "rule-regression";
  reproduced: boolean;
  completed: boolean;
  divergenceIndex: number | null;
  violations: number;
  steps: StepRecord[];
}
export function replay(result: EpisodeResult, scenario?: GameState["scenario"]): ReplayResult {
  const snapshot: Snapshot = structuredClone(result.initial);
  const mode = scenario && scenario !== snapshot.state.scenario ? "rule-regression" : "same-build";
  if (scenario) snapshot.state.scenario = scenario;
  const session = new GameSession(snapshot.state);
  session.restore(snapshot);
  const steps: StepRecord[] = [];
  let divergenceIndex: number | null = null;
  for (let index = 0; index < result.steps.length; index++) {
    const recorded = result.steps[index]!;
    const action = ActionSchema.parse(recorded.action);
    if (mode === "rule-regression") action.expectedStateId = session.rules.stateId(session.inspect());
    const before = session.inspect();
    const transition = session.act(action);
    const after = session.inspect();
    const assertions = verifyTransition(before, transition, after);
    steps.push({ action, before, after, transition, assertions, reason: "固定动作回放；未调用模型。" });
    if (mode === "same-build"
      && (canonical(before) !== canonical(recorded.before)
        || canonical(after) !== canonical(recorded.after)
        || canonical(transition) !== canonical(recorded.transition))) {
      divergenceIndex = index;
      break;
    }
  }
  const violations = steps.flatMap(step => step.assertions).filter(rule => !rule.passed).length;
  const originalFailedRules = new Set(result.steps.flatMap(step => step.assertions)
    .filter(rule => !rule.passed).map(rule => rule.ruleId));
  const reproduced = divergenceIndex === null && steps.some(step =>
    step.assertions.some(rule => !rule.passed && originalFailedRules.has(rule.ruleId)));
  return { mode, reproduced, completed: divergenceIndex === null && steps.length === result.steps.length,
    divergenceIndex, violations, steps };
}
