import { describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BatchPlanSchema, BatchAuthorizationSchema, batchDigest, checkBatchAuthorization, importBatchLinks, publicTestUrl } from "../packages/protocol/src/authorized-batch.ts";
import { runAuthorizedBatch } from "../packages/runner/src/authorized-batch.ts";
import { publicIPv4 } from "../packages/runner/src/authorized-network.ts";

function fixtures() {
  const plan = importBatchLinks("https://game-one.example.test/demo/\nhttps://game-two.example.test/demo/");
  const authorization = BatchAuthorizationSchema.parse({ version: plan.version, batchId: plan.batchId, planSha256: batchDigest(plan),
    grants: plan.targets.map(target => ({ targetId: target.id, targetSha256: batchDigest(target), status: "granted",
      authorityId: "fixture-owner", reference: "fixture-consent-only", approvedAt: new Date(Date.now() - 10000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(), rightsConfirmed: true, testEnvironment: true,
      syntheticDataOnly: true, safeGetOnly: true, browserExecution: true, metricsStorage: true })),
  });
  return { plan, authorization, approval: batchDigest({ plan, authorization }) };
}
const root = () => mkdtemp(join(tmpdir(), "playraanger-batch-"));
const observation = { status: "inspection-completed" as const, requests: 1, bytes: 500, blockedRequests: 0,
  resourceFailures: 0, canvasCount: 1, overflow: false, pageErrors: 0, missingResources: 0, error: null };

describe("批量导入和逐目标授权", () => {
  test("导入只创建计划，不生成授权；拒绝重复与过量链接", () => {
    expect(fixtures().plan.targets).toHaveLength(2);
    expect(() => importBatchLinks("https://game.example.test/\nhttps://game.example.test/")).toThrow();
    expect(() => importBatchLinks(Array.from({ length: 21 }, (_, index) => `https://g${index}.example.test/`).join("\n"))).toThrow();
    expect(() => importBatchLinks(" ")).toThrow();
  });
  test.each(["http://game.example.test/", "https://game.example.test/?token=x", "https://game.example.test/#x",
    "https://a:b@game.example.test/", "https://game.example.test/api/", "https://game.example.test/.env",
    "https://game.example.test/data.sql", "https://game.example.test/a%2fb", "https://game.example.test:444/",
    "https://game.example.test/a/../", "https://localhost/", "file:///a", "https://game.example.test/login/"])("拒绝不安全 URL %s", raw => {
    expect(() => publicTestUrl(raw)).toThrow();
  });
  test.each(["127.0.0.1", "10.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.1.1",
    "192.0.2.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "::ffff:8.8.8.8"])("拒绝非公网 IPv4 %s", address => {
    expect(publicIPv4(address)).toBe(false);
  });
  test("公网 IPv4 判定不发请求", () => { expect(publicIPv4("8.8.8.8")).toBe(true); });
  test.each(["pending", "revoked", "expired", "future", "missing", "private-data", "scope-changed", "budget-changed"])("任一目标 %s 导致整批不启动", async kind => {
    const { plan, authorization } = fixtures();
    if (kind === "pending" || kind === "revoked") authorization.grants[1]!.status = kind;
    if (kind === "expired") authorization.grants[1]!.expiresAt = new Date(Date.now() - 1).toISOString();
    if (kind === "future") authorization.grants[1]!.approvedAt = new Date(Date.now() + 10000).toISOString();
    if (kind === "missing") authorization.grants.pop();
    if (kind === "private-data") authorization.grants[1]!.syntheticDataOnly = false;
    if (kind === "scope-changed") plan.targets[1]!.url = "https://different.example.test/";
    if (kind === "budget-changed") plan.budgetPerTarget.maxRequests++;
    const inspect = vi.fn();
    const result = await runAuthorizedBatch(await root(), plan, authorization, batchDigest({ plan, authorization }), { inspect });
    expect(result.status).toBe("blocked"); expect(inspect).not.toHaveBeenCalled();
  });
  test("审批指纹必须与最终授权和计划一致，dry-run 不打开浏览器", async () => {
    const { plan, authorization, approval } = fixtures();
    expect(checkBatchAuthorization(plan, authorization).allowed).toBe(true);
    const inspect = vi.fn();
    expect((await runAuthorizedBatch(await root(), plan, authorization, undefined, { inspect })).status).toBe("blocked");
    expect((await runAuthorizedBatch(await root(), plan, authorization, approval, { inspect, dryRun: true })).status).toBe("dry-run");
    expect(inspect).not.toHaveBeenCalled();
  });
  test("授权替身实验顺序运行、独立报告，不伪造模型与付费效果", async () => {
    const { plan, authorization, approval } = fixtures();
    const inspect = vi.fn(async () => observation);
    const result = await runAuthorizedBatch(await root(), plan, authorization, approval, { inspect });
    expect(result.status).toBe("completed"); expect(inspect).toHaveBeenCalledTimes(2);
    const summary = JSON.parse(await readFile(join(result.directory, "summary.json"), "utf8"));
    expect(summary).toMatchObject({ actualCost: null, modelCalls: 0, allGamesPassed: false, executedTargets: 2 });
    expect(JSON.parse(await readFile(join(result.directory, "target-game-1.json"), "utf8"))).toMatchObject({ targetId: "game-1", requests: 1 });
  });
  test("取消或失败保留明确状态；不返回私人错误原文", async () => {
    const { plan, authorization, approval } = fixtures();
    const inspect = vi.fn(async () => { throw new Error("private-page-content"); });
    const result = await runAuthorizedBatch(await root(), plan, authorization, approval, { inspect });
    expect(result.status).toBe("incomplete");
    expect(await readFile(join(result.directory, "summary.json"), "utf8")).not.toContain("private-page-content");
    const cancelled = vi.fn();
    const outcome = await runAuthorizedBatch(await root(), plan, authorization, approval,
      { inspect: cancelled, signal: AbortSignal.abort() });
    expect(outcome.status).toBe("incomplete"); expect(cancelled).not.toHaveBeenCalled();
  });
  test("不允许扩大到任意 JS、账号、Cookie 或源文件写入", () => {
    expect(BatchPlanSchema.safeParse({ ...fixtures().plan, script: "fetch('/api/users')" }).success).toBe(false);
    expect(BatchAuthorizationSchema.safeParse({ ...fixtures().authorization, cookies: [] }).success).toBe(false);
  });
  test("巡检发现问题不能包装成成功调度；摘要可供权利人核验", async () => {
    const { plan, authorization, approval } = fixtures();
    const inspect = vi.fn(async () => ({ ...observation, status: "issues-found" as const, overflow: true }));
    const result = await runAuthorizedBatch(await root(), plan, authorization, approval, { inspect });
    expect(result.status).toBe("issues-found");
    expect(result.expectedScope.planSha256).toBe(authorization.planSha256);
    expect(result.expectedScope.targets[0]?.targetSha256).toBe(authorization.grants[0]?.targetSha256);
  });
  test("资源类型不能伪装成私密 JSON 读取器", () => {
    const { plan } = fixtures();
    plan.targets[0]!.resources = [{ url: "https://game.example.test/profile.json", kind: "image", mime: "application/json" }];
    expect(BatchPlanSchema.safeParse(plan).success).toBe(false);
  });
});
