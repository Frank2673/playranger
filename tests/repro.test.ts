import { describe, expect, test } from "vitest";
import { EpisodeSchema } from "../packages/runner/src/artifact.ts";
import {
  REPRO_OUTCOMES, assertSamplingCompatible, discreteDigest, draftFromUiRun, finalizeRepro,
  isLegacyRepro, observationDigest, parseRepro, parseReproDraft, playerPosition, positionDelta,
  reproDigest, reproIdFor, type ReproDraft,
} from "../packages/runner/src/repro.ts";

const gridAction = {
  command: "move_north", targetId: null, durationTicks: 1,
  actionId: "act-1", expectedStateId: "st-0",
} as const;

const step = (overrides: Record<string, unknown> = {}) => ({
  index: 0,
  action: { channel: "grid", action: gridAction },
  waitMs: 0,
  stateHash: null,
  note: null,
  ...overrides,
});

const draft = (overrides: Record<string, unknown> = {}): ReproDraft => ({
  protocolVersion: "0.2",
  createdAt: "2026-11-11T00:00:00.000Z",
  source: { kind: "artifact", ref: "runs/case-1/artifact.json" },
  target: { game: "grid-fixture", platform: "headless", url: null, buildHash: null, viewport: null },
  timing: { timestepMs: 16, maxSteps: 100, settleMs: 200 },
  seed: 20261111,
  steps: [step()],
  expected: { outcome: "DEFECT_CONFIRMED", ruleIds: ["chest.reward.once"] },
  notes: null,
  ...overrides,
}) as unknown as ReproDraft;

/** 统一取错误码（消息首段），避免把细节文案写进断言。 */
function codeOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return String((error as Error).message).split(" ")[0] ?? "";
  }
  return "<no-throw>";
}

describe("复现契约（T2.1 / D1）", () => {
  test("最小合法草稿可 finalize，且 id 由摘要派生", () => {
    const repro = finalizeRepro(draft());
    expect(repro.id).toMatch(/^repro-[a-f0-9]{12}$/);
    expect(repro.id).toBe(reproIdFor(reproDigest(repro)));
    expect(parseRepro(repro)).toEqual(repro);
  });

  test("ui 通道 + webgl 回环地址可用", () => {
    const repro = finalizeRepro(draft({
      target: {
        game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6",
        buildHash: "a".repeat(64), viewport: { width: 1280, height: 720, dpr: 1 },
      },
      steps: [step({ action: { channel: "ui", action: { type: "move_to", target: "Token_S1_A", actionId: "move:1" } } })],
      expected: { outcome: "DEFECT_CONFIRMED", ruleIds: ["regex.sequence"] },
    }));
    expect(repro.target.platform).toBe("webgl");
    expect(repro.steps).toHaveLength(1);
  });

  test("摘要与键序无关", () => {
    const a = finalizeRepro(draft());
    const reordered = draft();
    const shuffled = Object.fromEntries(Object.entries(reordered).reverse()) as unknown as ReproDraft;
    expect(reproDigest(finalizeRepro(shuffled))).toBe(reproDigest(a));
  });

  test("id 与 createdAt 不属于身份：改它们不改摘要", () => {
    const repro = finalizeRepro(draft());
    const renamed = parseRepro({ ...repro, id: "repro-0123456789ab", createdAt: "2027-01-01T00:00:00.000Z" });
    expect(reproDigest(renamed)).toBe(reproDigest(repro));
  });

  test("改一个动作参数就换摘要", () => {
    const base = finalizeRepro(draft());
    const changed = finalizeRepro(draft({ steps: [step({ waitMs: 120 })] }));
    expect(reproDigest(changed)).not.toBe(reproDigest(base));
  });

  test("多步记录要求 index 连续（0..2）", () => {
    const repro = finalizeRepro(draft({
      timing: { timestepMs: 16, maxSteps: 3, settleMs: 200 },
      steps: [step(), step({ index: 1 }), step({ index: 2 })],
    }));
    expect(repro.steps.map(item => item.index)).toEqual([0, 1, 2]);
  });

  test("buildHash 允许为空（工作树未提交）", () => {
    expect(finalizeRepro(draft()).target.buildHash).toBeNull();
  });

  test("outcome 值集包含证据包全部 status；PASSED 为复现专用", () => {
    const status = EpisodeSchema.shape.status as unknown as { options: readonly string[] };
    for (const value of status.options) expect(REPRO_OUTCOMES as readonly string[]).toContain(value);
    expect(REPRO_OUTCOMES as readonly string[]).toContain("PASSED");
    expect(status.options).not.toContain("PASSED");
  });

  test("PASSED 可用于正确路径的回归记录", () => {
    const repro = finalizeRepro(draft({ expected: { outcome: "PASSED", ruleIds: ["l6.sequence_valid"] } }));
    expect(repro.expected.outcome).toBe("PASSED");
  });

  test("draftFromUiRun：只把状态摘要写进记录，两步顺序正确", () => {
    const repro = finalizeRepro(draftFromUiRun({
      game: "l6", url: "http://127.0.0.1:8170/?level=6",
      viewport: { width: 1280, height: 720, dpr: 1 },
      timestepMs: 200, settleMs: 200, seed: "l6-baseline",
      sourceRef: "artifact.json", passed: true, ruleIds: ["l6.sequence_valid"],
      createdAt: "2026-11-11T00:00:00.000Z",
      steps: [
        {
          action: { type: "move_to", target: "Token_S1_A", ticks: 900, actionId: "move:1" },
          waitMs: 4310, state: { frame: 1, gate: { failCount: 0 } },
        },
        {
          action: { type: "reset", actionId: "reset" },
          waitMs: 1200, state: { frame: 2, gate: { failCount: 0 } },
        },
      ],
    }));
    expect(repro.steps.map(item => item.index)).toEqual([0, 1]);
    expect(repro.steps[0]?.stateHash).toMatch(/^[a-f0-9]{32}$/);
    expect(repro.steps[0]?.waitMs).toBe(4310);
    expect(repro.expected.outcome).toBe("PASSED");
    expect(repro.target.platform).toBe("webgl");
  });

  test("draftFromUiRun：失败运行记为 DEFECT_CONFIRMED", () => {
    const repro = finalizeRepro(draftFromUiRun({
      game: "l6", url: "http://localhost:8170/", timestepMs: 200, settleMs: 0, seed: 1,
      passed: false,
      steps: [{ action: { type: "reset", actionId: "r" }, waitMs: 0, state: { ok: false } }],
    }));
    expect(repro.expected.outcome).toBe("DEFECT_CONFIRMED");
  });

  test("draftFromUiRun：空步骤直接拒绝", () => {
    expect(codeOf(() => draftFromUiRun({
      game: "l6", url: "http://localhost:8170/", timestepMs: 200, settleMs: 0, seed: 1,
      passed: true, steps: [],
    }))).toBe("REPRO_INVALID");
  });

  test("draftFromUiRun：非回环 url 被拒绝", () => {
    expect(codeOf(() => draftFromUiRun({
      game: "l6", url: "http://example.com/", timestepMs: 200, settleMs: 0, seed: 1, passed: true,
      steps: [{ action: { type: "reset", actionId: "r" }, waitMs: 0, state: {} }],
    }))).toBe("REPRO_INVALID");
  });

  test("stateHash 允许 16-64 位小写十六进制", () => {
    const repro = finalizeRepro(draft({ steps: [step({ stateHash: "0123456789abcdef" })] }));
    expect(repro.steps[0]?.stateHash).toBe("0123456789abcdef");
  });

  test("未知协议版本即拒绝（0.1 属可读 legacy，不能被当非法）", () => {
    expect(codeOf(() => parseReproDraft(draft({ protocolVersion: "0.9" })))).toBe("REPRO_INVALID");
  });

  test("0.2 为当前写入口径：draftFromUiRun / finalizeRepro 都产出 0.2", () => {
    expect(finalizeRepro(draft()).protocolVersion).toBe("0.2");
    expect(finalizeRepro(draftFromUiRun({
      game: "l6", url: "http://127.0.0.1:8170/?level=6",
      timestepMs: 200, settleMs: 0, seed: 1, passed: true,
      steps: [{ action: { type: "reset", actionId: "r" }, waitMs: 0, state: {} }],
    })).protocolVersion).toBe("0.2");
  });

  test("0.1 旧记录永久可读且标为 legacy，不删除、不静默升级", () => {
    const legacy = parseReproDraft(draft({ protocolVersion: "0.1" }));
    expect(isLegacyRepro(legacy)).toBe(true);
    const repro = finalizeRepro(legacy);
    expect(repro.protocolVersion).toBe("0.1");
    expect(parseRepro(repro)).toEqual(repro);
    expect(isLegacyRepro(finalizeRepro(draft()))).toBe(false);
  });

  test("legacy 记录不得与新采样口径混比", () => {
    const repro = finalizeRepro(draft({ protocolVersion: "0.1" }));
    expect(codeOf(() => assertSamplingCompatible(repro))).toBe("REPRO_LEGACY_SAMPLE_MISMATCH");
    expect(codeOf(() => assertSamplingCompatible(finalizeRepro(draft())))).toBe("<no-throw>");
  });

  test("空步骤序列即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({ steps: [] })))).toBe("REPRO_INVALID");
  });

  test("index 跳号即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({ steps: [step({ index: 1 })] })))).toBe("REPRO_INVALID");
  });

  test("步数超过 maxSteps 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      timing: { timestepMs: 16, maxSteps: 1, settleMs: 200 },
      steps: [step(), step({ index: 1 })],
    })))).toBe("REPRO_INVALID");
  });

  test("source.ref 用绝对路径即拒绝（防目录外泄）", () => {
    expect(codeOf(() => parseReproDraft(draft({
      source: { kind: "artifact", ref: "D:\\secret\\a.json" },
    })))).toBe("REPRO_LEAK_PATH");
  });

  test("source.ref 含 .. 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      source: { kind: "log", ref: "../../outside/run.log" },
    })))).toBe("REPRO_LEAK_PATH");
  });

  test("notes 出现盘符路径即拒绝（必须脱敏）", () => {
    expect(codeOf(() => parseReproDraft(draft({
      notes: "日志在 C:\\Users\\hr173\\AppData\\Local 下",
    })))).toBe("REPRO_LEAK_PATH");
  });

  test("多余字段即拒绝（strict）", () => {
    expect(codeOf(() => parseReproDraft(draft({ extra: 1 })))).toBe("REPRO_INVALID");
  });

  test("草稿不允许自带 id", () => {
    expect(codeOf(() => parseReproDraft(draft({ id: "repro-0123456789ab" })))).toBe("REPRO_INVALID");
  });

  test("webgl 缺 url 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "l6", platform: "webgl", url: null, buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("webgl 指向非回环地址即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "l6", platform: "webgl", url: "http://example.com/", buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("非 webgl 平台不允许带 url", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "grid-fixture", platform: "headless", url: "http://127.0.0.1:8170/", buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("游戏目标允许白名单参数 level（R6）", () => {
    const repro = finalizeRepro(draft({
      target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
    }));
    expect(repro.target.url).toBe("http://127.0.0.1:8170/?level=6");
  });

  test("非白名单参数即拒绝（防把凭据带进记录）", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?token=abc", buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("重复参数即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6&level=7", buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("url 带 hash 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6#top", buildHash: null, viewport: null },
    })))).toBe("REPRO_INVALID");
  });

  test("状态摘要忽略帧号与性能窗口（重放才能对账）", () => {
    const a = observationDigest({ level: "L6", frame: 10, perf: { p95Ms: 7 }, player: { x: 1.23, z: 6 }, gate: { failCount: 0 } });
    const b = observationDigest({ level: "L6", frame: 9999, perf: { p95Ms: 31 }, player: { x: 1.24, z: 6.01 }, gate: { failCount: 0 } });
    expect(a).toBe(b);
  });

  test("状态摘要对玩法变化敏感（不能把真变化吃掉）", () => {
    const base = { level: "L6", gate: { failCount: 0, submitted: [] }, tokens: [{ name: "A", armed: true }] };
    const changed = { level: "L6", gate: { failCount: 1, submitted: [] }, tokens: [{ name: "A", armed: true }] };
    expect(observationDigest(base)).not.toBe(observationDigest(changed));
  });

  test("离散摘要忽略玩家位移与 token 坐标（位置只报偏移）", () => {
    const a = discreteDigest({
      level: "L6", player: { x: 0, y: 1.6, z: 9, grounded: true },
      tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: true, x: 0, y: 1.2, z: 10 }],
      gate: { submitted: ["A"], nextStation: 1, failCount: 0 },
    });
    const b = discreteDigest({
      level: "L6", player: { x: 0, y: 2.4, z: 19, grounded: false },
      tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: false, x: 0, y: 1.2, z: 10 }],
      gate: { submitted: ["A"], nextStation: 1, failCount: 0 },
    });
    // armed 是离散状态，必须影响摘要；位置不影响。这里只断言位置不影响：
    const c = discreteDigest({
      level: "L6", player: { x: 5, y: 9, z: 30, grounded: true },
      tokens: [{ name: "A", token: "A", isDecoy: false, station: 0, armed: false, x: 0, y: 1.2, z: 10 }],
      gate: { submitted: ["A"], nextStation: 1, failCount: 0 },
    });
    expect(b).toBe(c);
    expect(a).not.toBe(c);
  });

  test("离散摘要对提交进度敏感", () => {
    const base = { level: "L6", gate: { submitted: ["A"], nextStation: 1, failCount: 0 } };
    const next = { level: "L6", gate: { submitted: ["A", "B"], nextStation: 2, failCount: 0 } };
    expect(discreteDigest(base)).not.toBe(discreteDigest(next));
  });

  test("位置读取与偏移计算", () => {
    expect(playerPosition({ player: { x: 0, y: 1.6, z: 19.35 } })).toEqual({ x: 0, y: 1.6, z: 19.35 });
    expect(playerPosition({ player: null })).toBeNull();
    expect(positionDelta({ x: 0, y: 0, z: 19 }, { x: 0, y: 0, z: 19.5 })).toBe(0.5);
    expect(positionDelta(null, { x: 0, y: 0, z: 0 })).toBeNull();
  });

  test("prepareMs 可选，写入后可重放准备时长", () => {
    const repro = finalizeRepro(draft({ timing: { timestepMs: 200, settleMs: 200, prepareMs: 9000, maxSteps: 100 } }));
    expect(repro.timing.prepareMs).toBe(9000);
  });

  test("ui 动作 type 必须小写 snake_case", () => {
    expect(codeOf(() => parseReproDraft(draft({
      steps: [step({ action: { channel: "ui", action: { type: "Move", actionId: "a1" } } })],
    })))).toBe("REPRO_INVALID");
  });

  test("grid 动作缺 expectedStateId 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      steps: [step({
        action: {
          channel: "grid",
          action: { command: "move_north", targetId: null, durationTicks: 1, actionId: "a1" },
        },
      })],
    })))).toBe("REPRO_INVALID");
  });

  test("stateHash 格式非法即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({ steps: [step({ stateHash: "ZZZZ" })] })))).toBe("REPRO_INVALID");
  });

  test("timestepMs 为 0 即拒绝", () => {
    expect(codeOf(() => parseReproDraft(draft({
      timing: { timestepMs: 0, maxSteps: 100, settleMs: 200 },
    })))).toBe("REPRO_INVALID");
  });
});
