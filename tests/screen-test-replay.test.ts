import { expect, test } from "vitest";
import { parseScreenArgs, type Reading, type ScreenAction, type ScreenTarget } from "../packages/runner/src/screen-test/contract.ts";
import { runReplay } from "../packages/runner/src/screen-test/replay.ts";

const task = "拿到钥匙并验证宝箱只发一次奖励";

function harness(mode = "normal") {
  let time = 0;
  let serial = 0;
  let binding = "local";
  let step = 0;
  const actions: ScreenAction[] = [];
  const abort = new AbortController();
  const target: ScreenTarget = {
    binding: () => binding,
    async capture() {
      const x = mode === "blocked" ? Math.min(step + 1, 3) : Math.min(step + 1, 6);
      const reading: Reading = {
        id: mode === "repeated" ? 1 : ++serial,
        startedAt: time - (mode === "stale" ? 1000 : 0),
        binding, ready: true, player: { x, y: step === 6 ? 2 : 3 },
        tick: mode === "missed-click" && step === 9 ? 8 : step,
        coins: step < 8 ? 0 : step === 9 && mode === "duplicate" ? 30 : 15,
        hasKey: step >= 6, controls: { interact: { x: 60, y: 60 } },
      };
      return reading;
    },
    async dispatch(action) {
      actions.push(action);
      step++;
    },
    async close() {},
  };
  const options = {
    signal: abort.signal, now: () => time, sleep: async (ms: number) => { time += ms; },
  };
  const evidence = {
    async action(event: { phase: string }) {
      if (event.phase === "prepared" && mode === "cancel") abort.abort();
      if (event.phase === "prepared" && mode === "rebind") binding = "different";
    },
    async frame() {},
  };
  return { target, evidence, options, actions };
}

test("rejects unknown, duplicate or unregistered CLI inputs before a target is opened", () => {
  expect(parseScreenArgs(["--task", ` ${task} `, "--fixture", "normal"])).toEqual({
    taskId: "grid-lab.reward-once.v1", fixture: "normal",
  });
  expect(() => parseScreenArgs(["--task", "任意动作", "--fixture", "normal"])).toThrow();
  expect(() => parseScreenArgs(["--task", task, "--fixture", "public-server"])).toThrow();
  expect(() => parseScreenArgs(["--task", task, "--fixture", "normal", "--url", "http://localhost"])).toThrow();
  expect(() => parseScreenArgs(["--task", task, "--fixture", "normal", "--fixture", "normal"])).toThrow();
});

test.each(["stale", "repeated"])("rejects %s frames before dispatch", async mode => {
  const { target, evidence, options, actions } = harness(mode);
  expect(await runReplay(target, evidence, options)).toMatchObject({ status: "INCONCLUSIVE" });
  expect(actions).toHaveLength(0);
});

test.each([["cancel", "CANCELLED"], ["rebind", "TARGET_LOST"]])(
  "%s after logging preparation blocks the dispatch",
  async (mode, reason) => {
    const { target, evidence, options, actions } = harness(mode);
    expect(await runReplay(target, evidence, options)).toMatchObject({ status: "STOPPED", reason });
    expect(actions).toHaveLength(0);
  },
);

test("honors the action budget without dispatching one more action", async () => {
  const { target, evidence, options, actions } = harness();
  expect(await runReplay(target, evidence, { ...options, maxActions: 1 }))
    .toMatchObject({ status: "STOPPED", reason: "ACTION_BUDGET" });
  expect(actions).toHaveLength(1);
});

test.each([
  ["normal", "PASS", "REWARD_ONCE"],
  ["duplicate", "FAIL", "REWARD_REPEATED"],
  ["missed-click", "INCONCLUSIVE", "ACTION_NOT_OBSERVED"],
  ["blocked", "INCONCLUSIVE", "NO_PROGRESS"],
])("produces an independent verdict for %s", async (mode, status, reason) => {
  const { target, evidence, options, actions } = harness(mode);
  expect(await runReplay(target, evidence, options)).toMatchObject({ status, reason });
  expect(actions).toHaveLength(mode === "blocked" ? 5 : 9);
  if (mode === "blocked") expect(actions.every(action => action.kind === "key")).toBe(true);
});
