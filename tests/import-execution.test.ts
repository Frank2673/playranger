import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// vi.mock 会被提升，用 hoisted 承载可变状态，避开 TDZ。
const shared = vi.hoisted(() => ({
  actCalls: [] as unknown[],
  openUrls: [] as string[],
}));

// actAndSettle / 重放验证都不该在单测里真的开浏览器等待：mock 成即时返回。
vi.mock("../packages/runner/src/repro-replay.ts", async importOriginal => {
  const actual = await importOriginal<typeof import("../packages/runner/src/repro-replay.ts")>();
  return {
    ...actual,
    actAndSettle: vi.fn(async (_adapter: unknown, action: unknown) => {
      shared.actCalls.push(action);
      return {};
    }),
    runReproReplayRecord: vi.fn(async () => ({ state: "same" })),
  };
});

import { WebGlAdapter } from "../packages/runner/src/webgl-adapter.ts";
import {
  EXTERNAL_EXECUTION_DISCLAIMER, checkExecutionAuthorization,
  isLoopbackHost, runImport,
} from "../packages/runner/src/import-probe.ts";

const OBSERVATION = {
  episodeId: "ep", stateId: "s1", tick: 1,
  player: { x: 1, y: 1 }, coins: 0, chests: [], hasKey: false,
  keyPosition: { x: 1, y: 1 }, exitPosition: { x: 1, y: 1 }, walls: [],
  legalActions: ["move_to:a", "move_to:b"],
  outcome: { terminated: false, truncated: false },
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "playranger-import-"));
  shared.actCalls.length = 0;
  shared.openUrls.length = 0;
  delete process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION;
  delete process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS;
  // 健康探测：返回带 canvas 的 HTML，不触网。
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    "<html><body><canvas id=c></canvas></body></html>",
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  )));
  // 能力探测：用假 adapter 代替真实浏览器；act 被记录以便断言「是否真的执行」。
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

describe("一键导入的真实执行授权闸与归因", () => {
  test("① 默认 import 只探测不执行：无 act 调用、attribution=probe-only", async () => {
    const result = await runImport(loopback, root);
    expect(result.attribution).toBe("probe-only");
    expect(shared.actCalls).toHaveLength(0);
    // 能力探测仍会打开一次浏览器（读桥），只是不执行动作。
    expect(shared.openUrls).toHaveLength(1);
    expect(result.reproId).toBeNull();
  });

  test("② --make-repro 传下去后走执行分支：真实执行两步并标授权实测", async () => {
    const result = await runImport(loopback, root, { makeRepro: true });
    expect(shared.actCalls).toHaveLength(2);
    expect(result.attribution).toBe("authorized-external-execution");
    // loopback 授权执行仍可生成本地可复现骨架，保持 state-ready（闭环成绩）。
    expect(result.status).toBe("state-ready");
    expect(result.reproId).not.toBeNull();
    expect(result.checks.some(item => item.name === "repro-skeleton")).toBe(false);
  });

  test("③ healthOnly 即使带 makeRepro 也不执行、不触发授权闸", async () => {
    const result = await runImport(loopback, root, { healthOnly: true, makeRepro: true });
    expect(result.attribution).toBe("probe-only");
    expect(shared.actCalls).toHaveLength(0);
    expect(shared.openUrls).toHaveLength(0);
  });

  test("④ 远程 URL + makeRepro 无授权 env → EXTERNAL_EXECUTION_REQUIRES_EXPLICIT_CONSENT", async () => {
    await expect(runImport("https://community.example.com/game/", root, { makeRepro: true }))
      .rejects.toThrow("EXTERNAL_EXECUTION_REQUIRES_EXPLICIT_CONSENT");
    expect(shared.openUrls).toHaveLength(0); // 闸在开浏览器之前
  });

  test("⑤ 远程获准但仍为 http → EXTERNAL_EXECUTION_REQUIRES_TLS；https 才放行", async () => {
    process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION = "1";
    await expect(runImport("http://community.example.com/game/", root, { makeRepro: true }))
      .rejects.toThrow("EXTERNAL_EXECUTION_REQUIRES_TLS");
    const allowed = await runImport("https://community.example.com/game/", root, { makeRepro: true });
    expect(allowed.attribution).toBe("authorized-external-execution");
    // 有真实执行，但绝不标 state-ready（那意味着本地夹具可复现的闭环成绩）。
    expect(allowed.status).toBe("authorized-execution");
    // 远程页不满足 repro 的 loopback 约束：执行已发生，但不冒充本地夹具可复现骨架。
    expect(allowed.reproId).toBeNull();
    expect(allowed.verifiedSame).toBeNull();
    // 骨架失败不静默：checks 里留一条可解释的失败项。
    const skeletonCheck = allowed.checks.find(item => item.name === "repro-skeleton");
    expect(skeletonCheck).toMatchObject({ ok: false });
    expect(skeletonCheck!.detail).toContain("REPRO_INVALID");
    expect(skeletonCheck!.detail).toContain("loopback");
  });

  test("⑥ loopback 三种写法都判为本机；checkExecutionAuthorization 纯函数可独立复用", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("community.example.com")).toBe(false);
    expect(() => checkExecutionAuthorization(new URL(loopback), { makeRepro: true })).not.toThrow();
    expect(() => checkExecutionAuthorization(new URL("https://x.example/"), { makeRepro: false })).not.toThrow();
    expect(() => checkExecutionAuthorization(new URL("https://x.example/"), {})).not.toThrow();
  });

  test("⑦ 远程授权页 report.md：免责声明 + 无骨架原因 + 不冒充闭环，且无夸大措辞", async () => {
    process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION = "1";
    await runImport("https://community.example.com/game/", root, { makeRepro: true });
    // 目录名是 import-<时间戳>，取唯一新建的目录。
    const dirs = (await readdir(join(root, "runs"))).filter(name => name.startsWith("import-"));
    expect(dirs).toHaveLength(1);
    const report = await readFile(join(root, "runs", dirs[0]!, "report.md"), "utf8");
    expect(report).toContain("authorized-execution");
    expect(report).toContain("authorized-external-execution");
    expect(report).toContain(EXTERNAL_EXECUTION_DISCLAIMER);
    expect(report).toContain("不构成确定性闭环成绩");
    expect(report).toContain("有真实 act/observe，但无 repro 骨架、不可本地重放");
    // 骨架失败在报告表格里可见，不静默 null。
    expect(report).toContain("| repro-skeleton | FAIL |");
    expect(report).toContain("REPRO_INVALID");
    expect(report).not.toContain("自动试玩测试");
    expect(report).not.toContain("确定性闭环成绩通过");
  });

  test("⑧ CLI 与帮助文本的归因措辞与共享常量一致（静态断言，防两处漂移）", async () => {
    const cli = await readFile(new URL("../packages/runner/src/cli.ts", import.meta.url), "utf8");
    const usage = await readFile(new URL("../packages/runner/src/usage.ts", import.meta.url), "utf8");
    expect(cli).toContain("EXTERNAL_EXECUTION_DISCLAIMER");
    expect(cli).toContain('makeRepro: values["make-repro"] === true');
    expect(cli).toContain("归因：");
    expect(cli).toContain('result.status === "authorized-execution"');
    expect(cli).toContain("不可本地重放");
    expect(usage).toContain("--make-repro");
    expect(usage).toContain("不构成确定性闭环成绩");
    expect(usage).not.toContain("自动试玩测试");
  });

  test("⑨ 白名单已配置但主机不在名单 → EXTERNAL_EXECUTION_HOST_NOT_ALLOWED（env 已设也不放行）", async () => {
    process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION = "1";
    process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS = "other.example.com,10.0.0.2:3000";
    await expect(runImport("https://community.example.com/game/", root, { makeRepro: true }))
      .rejects.toThrow("EXTERNAL_EXECUTION_HOST_NOT_ALLOWED");
    expect(shared.openUrls).toHaveLength(0); // 白名单闸也在开浏览器之前
  });

  test("⑩ 白名单命中 → 放行，且授权留痕写进 checks（可查「为什么允许执行」）", async () => {
    process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION = "1";
    process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS = "community.example.com";
    const result = await runImport("https://community.example.com/game/", root, { makeRepro: true });
    expect(result.attribution).toBe("authorized-external-execution");
    const auth = result.checks.find(item => item.name === "execution-authorization");
    expect(auth).toMatchObject({ ok: true });
    expect(auth!.detail).toContain("白名单命中");
    expect(auth!.detail).toContain("community.example.com");
  });

  test("⑪ 纯探测也留痕 execution-authorization：写明闸未启用、未执行动作", async () => {
    const result = await runImport(loopback, root);
    const auth = result.checks[0]!;
    expect(auth.name).toBe("execution-authorization");
    expect(auth.ok).toBe(true);
    expect(auth.detail).toContain("纯探测");
    expect(auth.detail).toContain("127.0.0.1:4317");
  });
});
