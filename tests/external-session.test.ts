import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// vi.mock 会被提升，用 hoisted 承载可变状态，避开 TDZ。
const shared = vi.hoisted(() => ({
  actCalls: [] as unknown[],
  openUrls: [] as string[],
}));

// actAndSettle 不该在单测里真的开浏览器等待：mock 成即时返回并记录调用。
vi.mock("../packages/runner/src/repro-replay.ts", async importOriginal => {
  const actual = await importOriginal<typeof import("../packages/runner/src/repro-replay.ts")>();
  return {
    ...actual,
    actAndSettle: vi.fn(async (_adapter: unknown, action: unknown) => {
      shared.actCalls.push(action);
      return {};
    }),
  };
});

import { WebGlAdapter } from "../packages/runner/src/webgl-adapter.ts";
import { parseSessionJsonl } from "../packages/runner/src/session-persistence.ts";
import {
  DEFAULT_EXTERNAL_SESSION_STEPS, DEFAULT_EXTERNAL_SESSION_TIME_MS, runExternalSession,
} from "../packages/runner/src/external-session.ts";
import { EXTERNAL_EXECUTION_DISCLAIMER } from "../packages/runner/src/import-probe.ts";

const OBSERVATION = {
  episodeId: "ep", stateId: "s1", tick: 1,
  player: { x: 1, y: 1 }, coins: 0,
  legalActions: ["move_to:a", "move_to:b"],
  outcome: { terminated: false, truncated: false },
};

const NOT_READY_OBSERVATION = { episodeId: "ep", stateId: "s0", tick: 0, legalActions: [] };

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "playranger-external-session-"));
  shared.actCalls.length = 0;
  shared.openUrls.length = 0;
  delete process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION;
  delete process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS;
  // 用假 adapter 代替真实浏览器；act 被记录以便断言「是否真的执行」。
  vi.spyOn(WebGlAdapter, "open").mockImplementation(async (url: string) => {
    shared.openUrls.push(url);
    return {
      observe: vi.fn(async () => ({ ...OBSERVATION })),
      act: vi.fn(async () => undefined),
      gpuInfo: vi.fn(async () => ({ vendor: "mock", renderer: "mock-renderer", software: true })),
      close: vi.fn(async () => undefined),
    } as unknown as WebGlAdapter;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION;
  delete process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS;
  await rm(root, { recursive: true, force: true });
});

const loopback = "http://127.0.0.1:4317/";

describe("external-session 有界多步试玩（机制验证版）", () => {
  test("① 无授权 env 的远程 URL 直接拒绝：同一授权闸，浏览器都没开", async () => {
    await expect(runExternalSession("https://community.example.com/game/", root))
      .rejects.toThrow("EXTERNAL_EXECUTION_REQUIRES_EXPLICIT_CONSENT");
    expect(shared.openUrls).toHaveLength(0);
  });

  test("② 白名单未命中也拒绝（EXTERNAL_EXECUTION_HOST_NOT_ALLOWED）；命中才放行", async () => {
    process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION = "1";
    process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS = "other.example.com";
    await expect(runExternalSession("https://community.example.com/game/", root))
      .rejects.toThrow("EXTERNAL_EXECUTION_HOST_NOT_ALLOWED");
    process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS = "community.example.com";
    const result = await runExternalSession("https://community.example.com/game/", root, { steps: 2 });
    expect(result.status).toBe("executed");
    expect(result.checks.some(item => item.name === "execution-authorization" && item.detail.includes("白名单命中"))).toBe(true);
  });

  test("③ 无桥：blocked + BRIDGE_NOT_FOUND + probe-only，零执行，不冒充", async () => {
    vi.mocked(WebGlAdapter.open).mockImplementation(async () => {
      throw new Error("BRIDGE_MISSING waitForFunction timeout");
    });
    const result = await runExternalSession(loopback, root);
    expect(result.status).toBe("blocked");
    expect(result.code).toBe("BRIDGE_NOT_FOUND");
    expect(result.attribution).toBe("probe-only");
    expect(result.targetKind).toBe("external-game");
    expect(result.executedSteps).toBe(0);
    expect(shared.actCalls).toHaveLength(0);
    // blocked 也落盘产物，但写明未执行，不写 session.jsonl 步骤链。
    await expect(stat(join(result.directory, "summary.json"))).resolves.toBeTruthy();
    const report = await readFile(join(result.directory, "report.md"), "utf8");
    expect(report).toContain("blocked");
    expect(report).toContain("未执行任何动作，不冒充试玩实测");
    await expect(stat(join(result.directory, "session.jsonl"))).rejects.toThrow();
  });

  test("④ 桥在但 legalActions 为空 → blocked/NOT_READY，零执行", async () => {
    vi.mocked(WebGlAdapter.open).mockImplementation(async (url: string) => {
      shared.openUrls.push(url);
      return {
        observe: vi.fn(async () => ({ ...NOT_READY_OBSERVATION })),
        act: vi.fn(async () => undefined),
        gpuInfo: vi.fn(async () => ({ vendor: "mock", renderer: "mock", software: true })),
        close: vi.fn(async () => undefined),
      } as unknown as WebGlAdapter;
    });
    const result = await runExternalSession(loopback, root);
    expect(result.status).toBe("blocked");
    expect(result.code).toBe("NOT_READY");
    expect(result.attribution).toBe("probe-only");
    expect(result.stopReason).toBe("no-legal-actions");
    expect(shared.actCalls).toHaveLength(0);
    expect(result.checks.find(item => item.name === "readiness")?.ok).toBe(false);
  });

  test("⑤ 步数上限生效：--steps 3 → 恰好执行 3 步，stopReason=step-limit，哈希链完整", async () => {
    const result = await runExternalSession(loopback, root, { steps: 3 });
    expect(result.status).toBe("executed");
    expect(result.code).toBe("OK_EXECUTED");
    expect(result.executedSteps).toBe(3);
    expect(result.limits.steps).toBe(3);
    expect(result.stopReason).toBe("step-limit");
    expect(result.attribution).toBe("authorized-external-execution");
    expect(shared.actCalls).toHaveLength(3);
    // 逐行落盘的是 sha256 链：行数、链完整性都验，不是口头承诺。
    const chain = await parseSessionJsonl(join(result.directory, "session.jsonl"));
    expect(chain.rows).toHaveLength(3);
    expect(chain.chainBroken).toBe(false);
    expect(chain.unconfirmedTail).toBe(false);
    expect(chain.rows.every(row => (row.data as { kind?: string }).kind === "step")).toBe(true);
  });

  test("⑥ 时长上限生效：timeMs 用尽即停，已执行步骤保留", async () => {
    const result = await runExternalSession(loopback, root, { steps: 50, timeMs: 1000 });
    expect(result.limits.timeMs).toBe(1000);
    expect(result.stopReason).toBe("time-limit");
    expect(result.executedSteps).toBeGreaterThanOrEqual(1);
    expect(result.executedSteps).toBeLessThan(50);
    expect(result.elapsedMs).toBeLessThan(60_000);
  });

  test("⑦ 默认上限写进结果；产物 summary.json / report.md 含免责声明与诚实边界表述", async () => {
    const result = await runExternalSession(loopback, root);
    expect(result.limits.steps).toBe(DEFAULT_EXTERNAL_SESSION_STEPS);
    expect(result.limits.timeMs).toBe(DEFAULT_EXTERNAL_SESSION_TIME_MS);
    expect(result.executedSteps).toBe(DEFAULT_EXTERNAL_SESSION_STEPS);

    const summary = JSON.parse(await readFile(join(result.directory, "summary.json"), "utf8")) as {
      status: string; targetKind: string; attribution: string;
      executedSteps: number; limits: { steps: number; timeMs: number };
    };
    expect(summary.status).toBe("executed");
    expect(summary.targetKind).toBe("external-game");
    expect(summary.attribution).toBe("authorized-external-execution");
    expect(summary.executedSteps).toBe(summary.limits.steps);
    expect(summary.limits.timeMs).toBe(DEFAULT_EXTERNAL_SESSION_TIME_MS);

    const report = await readFile(join(result.directory, "report.md"), "utf8");
    expect(report).toContain(EXTERNAL_EXECUTION_DISCLAIMER);
    expect(report).toContain("有界试玩记录，非 oracle 判定，非确定性闭环");
    expect(report).toContain("不接 oracle / repair / 违规判定");
    // 诚实措辞自查：不写「自动测试任意网页」之类的夸大表述。
    expect(report).not.toContain("自动测试任意网页");
    expect(report).not.toContain("自动试玩测试");
  }, 20_000);

  test("⑧ 非法 options：steps/timeMs 越界 → 具名错误码，不静默钳制", async () => {
    await expect(runExternalSession(loopback, root, { steps: 0 }))
      .rejects.toThrow("EXTERNAL_SESSION_STEPS_INVALID");
    await expect(runExternalSession(loopback, root, { steps: 101 }))
      .rejects.toThrow("EXTERNAL_SESSION_STEPS_INVALID");
    await expect(runExternalSession(loopback, root, { timeMs: 500 }))
      .rejects.toThrow("EXTERNAL_SESSION_TIME_INVALID");
    await expect(runExternalSession(loopback, root, { timeMs: 700_000 }))
      .rejects.toThrow("EXTERNAL_SESSION_TIME_INVALID");
  });
});
