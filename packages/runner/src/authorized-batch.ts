import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BatchPlanSchema, BatchAuthorizationSchema, batchDigest, checkBatchAuthorization } from "../../protocol/src/authorized-batch.ts";
import { inspectAuthorizedTarget, type BatchInspection } from "./authorized-browser.ts";
import { sha256 } from "./artifact.ts";

export async function runAuthorizedBatch(outputRoot: string, rawPlan: unknown, rawAuthorization: unknown,
  approvalDigest: string | undefined, options: { dryRun?: boolean; signal?: AbortSignal;
    inspect?: typeof inspectAuthorizedTarget } = {}) {
  const plan = BatchPlanSchema.parse(rawPlan);
  const authorization = BatchAuthorizationSchema.parse(rawAuthorization);
  const approval = batchDigest({ plan, authorization });
  const gate = checkBatchAuthorization(plan, authorization);
  const expectedScope = { planSha256: batchDigest(plan), targets: plan.targets.map(target => ({ targetId: target.id, targetSha256: batchDigest(target) })) };
  const directory = join(outputRoot, `authorized-batch-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const save = async (name: string, value: unknown) => {
    const text = JSON.stringify(value, null, 2);
    await writeFile(join(directory, name), text, { flag: "wx" });
    await writeFile(join(directory, `${name}.sha256`), sha256(text), { flag: "wx" });
  };
  const rows: ({ targetId: string; buildId: string } & BatchInspection)[] = [];
  await save("authorization-check.json", { plan, authorization, gate, approval, expectedScope,
    checkedAt: new Date().toISOString(), signatureVerified: false,
    scope: "synthetic test environment, static GET inspection, metrics only; no model, login, API or source repair" });
  const allowed = gate.allowed && approvalDigest === approval;
  let status: "dry-run" | "blocked" | "completed" | "issues-found" | "incomplete" = options.dryRun ? "dry-run" : !allowed ? "blocked" : "completed";
  if (!options.dryRun && allowed) {
    for (const target of plan.targets) {
      // Recheck the entire batch and approval window before every target; never partially authorize a batch.
      if (options.signal?.aborted || !checkBatchAuthorization(plan, authorization).allowed) { status = "incomplete"; break; }
      const remainingMs = Math.min(plan.budgetPerTarget.maxMs,
        ...authorization.grants.map(item => Date.parse(item.expiresAt!) - Date.now()));
      if (remainingMs <= 0) { status = "incomplete"; break; }
      const signal = AbortSignal.any([AbortSignal.timeout(remainingMs), ...(options.signal ? [options.signal] : [])]);
      let inspection: BatchInspection;
      try { inspection = await (options.inspect ?? inspectAuthorizedTarget)(target, plan.budgetPerTarget, signal); }
      catch { inspection = { status: "environment-failure", requests: 0, bytes: 0, blockedRequests: 0,
        resourceFailures: 0, canvasCount: null, overflow: null, pageErrors: 0, missingResources: 0,
        error: signal.aborted ? "BATCH_CANCELLED_OR_TIMEOUT" : "BATCH_INSPECTION_FAILED" }; }
      rows.push({ targetId: target.id, buildId: target.buildId, ...inspection });
      await save(`target-${target.id}.json`, rows.at(-1));
      if (["environment-failure", "policy-limited"].includes(inspection.status)) status = "incomplete";
      else if (inspection.status === "issues-found" && status === "completed") status = "issues-found";
    }
  }
  await save("summary.json", { status, approval, gate, rows, executedTargets: rows.length,
    inspectionScopeOnly: true, allGamesPassed: false, modelCalls: 0, actualCost: null,
    originalsModifiedByTool: false, authorizationAuthenticity: "operator must verify rights and referenced authorization outside this tool" });
  await writeFile(join(directory, "report.md"), ["# 批量授权游戏链接巡检", "", `状态：${status}；实际执行 ${rows.length}/${plan.targets.length}。`,
    "仅测试授权的合成数据环境页面与静态资源；没有模型调用、登录、表单提交、业务 API、数据库连接、源码修改或私密信息导出。",
    "授权文件是待核验的操作依据，不是软件签发的法律授权；operator 必须核验权利人及书面范围。", "",
    "| 目标 | 结果 | 请求 | 字节 | 被阻止请求 | 资源失败 | Canvas 数 | 页面错误数 |", "|---|---|---:|---:|---:|---:|---:|---:|",
    ...rows.map(row => `| ${row.targetId} | ${row.status} | ${row.requests} | ${row.bytes} | ${row.blockedRequests} | ${row.resourceFailures} | ${row.canvasCount ?? "未测"} | ${row.pageErrors} |`), "",
    "## 实际观察（DOM 指标，不是视觉识别）",
    ...rows.map(row => `- ${row.targetId}：Canvas ${row.canvasCount ?? "未读取"}；横向溢出 ${row.overflow ?? "未读取"}；缺少预期资源 ${row.missingResources}。`),
    "## 建议与边界", "资源失败：在游戏所有者的测试构建中检查已声明路径、MIME 与非空内容；只建议，不改文件。",
    "受策略限制：由权利人确认必要静态资源后更新清单，并重新签批计划；不通过放开 API、登录或通配域名绕过限制。",
    "玩法正确性、视觉质量、联网功能和缺陷回放均未由本次巡检证明；inspection-completed 不表示游戏无缺陷。",
  ].join("\n"), { flag: "wx" });
  return { directory, status, approval, gate, expectedScope, rows };
}
