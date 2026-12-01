import { describe, expect, test } from "vitest";
import {
  checkPatrolBaseline, checkPatrolPlan, comparePatrol, comparePatrolPerf, errorSignature,
  normalizeErrorText, patrolPlanHash, redactErrorText,
} from "../packages/runner/src/patrol.ts";
import { PatrolPlanSchema, PatrolResultSchema, type PatrolResult } from "../packages/runner/src/patrol-schema.ts";
import { patrolMarkdown, remediation } from "../packages/runner/src/patrol-report.ts";
import { isSoftwareRenderer } from "../packages/runner/src/webgl-adapter.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import plan from "../examples/patrol-self-test.json";

const base = () => PatrolPlanSchema.parse(plan);

const withPerf = (software: boolean, p95Ms: number): PatrolResult => ({
  version: "0.2", tool: "PlayRaanger", targetId: "tool-self", targetKind: "tool-self-test", buildLabel: "a",
  planSha256: sha256("same-plan"), startedAt: new Date().toISOString(), elapsedMs: 1, status: "issues-found",
  actions: [{ index: 0, type: "assert-visible", location: "#canvas", status: "passed", screenshot: "frame-001.png" }],
  assertionsExecuted: 1, evidence: [], findings: [],
  comparison: { status: "not-requested", baselineSha256: null, introduced: [], persistent: [], notObservedThisRun: [] },
  coverage: { browserInteraction: true, runtimeErrors: true, resourceResponses: true, visualSemantics: false,
    saveMigration: false, nativePlatforms: false, modifiesSource: false, modelCalled: false },
  limitations: ["未测试全部玩法。"],
  runtime: { canvas: true, webglAvailable: true, webglContextLost: false,
    gpu: { vendor: software ? "none" : "Google Inc. (NVIDIA)", renderer: software ? "none" : "RTX 3060", software } },
  perf: { totalFrames: 600, sampledFrames: 300, sampledMs: 5000, p50Ms: 8, p95Ms, maxMs: 40,
    stallThresholdMs: 100, stallCount: 0, longTaskCount: 1, longTaskTotalMs: 60,
    frameBudgetMs: 16, overBudget: false, hardwareRepresentative: !software },
});

describe("错误类归并（不再把不同报错塌缩成一条）", () => {
  test("同一类报错换掉随机数、UUID 与时间戳后仍是同一指纹", () => {
    const a = "Failed to load resource 404 for texture 5523188 at 2026-11-20T10:30:00.123Z";
    const b = "Failed to load resource 404 for texture 9912043 at 2026-11-21T11:00:00.000Z";
    expect(errorSignature(a)).toBe(errorSignature(b));
    expect(errorSignature(a)).toMatch(/^[a-f0-9]{12}$/);
  });

  test("语义不同的报错不被归并：404 与 500 是两类", () => {
    expect(errorSignature("HTTP 404")).not.toBe(errorSignature("HTTP 500"));
    expect(normalizeErrorText("HTTP 404")).toContain("404");
  });

  test("长十六进制与 UUID 被抹掉，不留可关联的原始标识", () => {
    const normalized = normalizeErrorText("session 3f9c1a2b-4d5e-6f70-8192-a3b4c5d6e7f8 hash deadbeefcafebabe");
    expect(normalized).toContain("<uuid>");
    expect(normalized).toContain("<hex>");
    expect(normalized).not.toContain("deadbeefcafebabe");
    expect(normalized.length).toBeLessThanOrEqual(200);
  });
});

describe("报错原文脱敏（只在计划显式开启 capture 时才走到这里）", () => {
  test("凭据、邮箱、令牌一律不外显", () => {
    const text = redactErrorText("token=abc123SECRET contact dev@example.com key sk-abcdefgh12345678");
    expect(text).not.toContain("abc123SECRET");
    expect(text).not.toContain("dev@example.com");
    expect(text).not.toContain("sk-abcdefgh12345678");
    expect(text).toContain("<credential-redacted>");
    expect(text).toContain("<email-redacted>");
    expect(text).toContain("<token-redacted>");
  });

  test("先吃掉 URL 里的凭据，再吃掉 query，两步都不留原文", () => {
    expect(redactErrorText("GET http://user:pw123@127.0.0.1:4317/a.png")).toContain("<url-with-credentials>");
    const query = redactErrorText("GET http://127.0.0.1:4317/a.png?sig=TOPSECRET");
    expect(query).not.toContain("TOPSECRET");
    expect(query).toContain("?<query-redacted>");
  });

  test("摘要长度有上限，不会因为一条巨长报错撑爆产物", () => {
    expect(redactErrorText("x".repeat(5000)).length).toBeLessThanOrEqual(300);
  });
});

describe("帧时间对照：采样不可解释时给原因，不给结论", () => {
  test("任一侧没采样就是 not-sampled", () => {
    const comparison = comparePatrolPerf({ ...withPerf(false, 12), perf: undefined }, withPerf(false, 10));
    expect(comparison.status).toBe("not-sampled");
    expect(comparison.ratio).toBeNull();
    expect(comparison.reason).toContain("不能用未采样的那一侧宣称性能无回归");
  });

  test("软件光栅化下不可比，且理由指名是哪一侧", () => {
    const comparison = comparePatrolPerf(withPerf(true, 40), withPerf(false, 10));
    expect(comparison.status).toBe("incomparable");
    expect(comparison.ratio).toBeNull();
    expect(comparison.reason).toContain("当前构建是软件光栅化");
    expect(comparePatrolPerf(withPerf(true, 40), withPerf(true, 10)).reason).toContain("两侧都是");
  });

  test("两侧都是真实 GPU 才给倍数", () => {
    const comparison = comparePatrolPerf(withPerf(false, 15), withPerf(false, 10));
    expect(comparison.status).toBe("compared");
    expect(comparison.ratio).toBe(1.5);
    expect(comparison.reason).toBeNull();
  });

  test("comparePatrol 会把帧时间对照一起带出来", () => {
    expect(comparePatrol(withPerf(true, 40), withPerf(false, 10)).perf?.status).toBe("incomparable");
  });
});

describe("运行期身份判定", () => {
  test("SwiftShader / vendor=none 判为软件光栅化，真实 GPU 不判", () => {
    expect(isSoftwareRenderer("none", "none")).toBe(true);
    expect(isSoftwareRenderer("Google Inc. (Google)", "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))")).toBe(true);
    expect(isSoftwareRenderer("Google Inc. (NVIDIA)", "ANGLE (NVIDIA, GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe(false);
  });
});

describe("计划预检（不开浏览器就知道计划写错了）", () => {
  test("示例计划本身没有告警，且预算余量算得出来", () => {
    const check = checkPatrolPlan(plan);
    expect(check.valid).toBe(true);
    expect(check.warnings).toEqual([]);
    expect(check.assertionCount).toBe(3);
    expect(check.declaredWaitMs).toBe(2000);
    expect(check.budgetHeadroomMs).toBe(28000);
    expect(check.planSha256).toBe(patrolPlanHash(base()));
  });

  test("示例计划的可比较哈希被钉住：改动它等于让所有既有基线失效", () => {
    // 这个常量是 0.1 基线的兼容契约。若确需变更计划的可比较形状，
    // 必须同时更新此常量、在 docs/PATROL-AND-VAULT.md 写明迁移方式，并重录基线。
    // 资源内容真值层是可选字段：base() 未声明 resources，哈希必须仍是这个常量（逐字节不变）。
    expect("resources" in base()).toBe(false);
    expect(patrolPlanHash(base())).toBe("24026ab87e70167589933e4d9294efaeadea19dec5d09a50af3451f1f9d6d4e8");
  });

  test("没有断言、wait 吃光预算、采样窗口过长、开启原文采集都会提前告警", () => {
    const noAssertion = checkPatrolPlan({ ...plan, actions: [{ type: "wait", ms: 100 }] });
    expect(noAssertion.warnings.join("\n")).toContain("没有任何明确断言");

    const noBudget = checkPatrolPlan({ ...plan, timeoutMs: 3000,
      actions: [{ type: "wait", ms: 2000 }, { type: "wait", ms: 1500 }, { type: "assert-visible", selector: "#a" }] });
    expect(noBudget.warnings.join("\n")).toContain("已吃掉全部预算");

    const perfTooLong = checkPatrolPlan({ ...plan, timeoutMs: 3000, perf: { sampleMs: 5000 } });
    expect(perfTooLong.warnings.join("\n")).toContain("实际采样会被截短");

    const capture = checkPatrolPlan({ ...plan, capture: { consoleText: true } });
    expect(capture.warnings.join("\n")).toContain("报错原文采集");
    expect(capture.capture).toEqual({ consoleText: true, pageErrorText: false });
  });

  test("外部游戏只有一条断言时提示覆盖面不足", () => {
    const check = checkPatrolPlan({ ...plan, targetKind: "external-game",
      actions: [{ type: "assert-visible", selector: "#a" }] });
    expect(check.warnings.join("\n")).toContain("覆盖面通常不足");
  });

  test("query 默认禁止，声明白名单后才放行；query 算目标、端口算构建", () => {
    const levelUrl = "http://127.0.0.1:4317/?level=6";
    expect(() => checkPatrolPlan({ ...plan, url: levelUrl })).toThrow("VISUAL_CAPTURE_QUERY_NOT_ALLOWED");
    const allowed = checkPatrolPlan({ ...plan, url: levelUrl, urlParams: ["level"] });
    expect(allowed.url.queryKeys).toEqual(["level"]);
    // 换端口 = 换构建，仍可对照
    expect(checkPatrolPlan(plan, "http://127.0.0.1:9000/").planSha256).toBe(patrolPlanHash(base()));
    // 换关卡 = 换被测目标，不得互相对照，否则「无回归」是假的
    const otherLevel = checkPatrolPlan({ ...plan, url: "http://127.0.0.1:4317/?level=7", urlParams: ["level"] });
    expect(otherLevel.planSha256).not.toBe(allowed.planSha256);

    const dangling = checkPatrolPlan({ ...plan, urlParams: ["level"] });
    expect(dangling.warnings.join("\n")).toContain("没有任何 query 键");
  });

  test("--url 覆盖会被重新校验，非本机地址照样拒绝", () => {
    const override = checkPatrolPlan(plan, "http://127.0.0.1:9000/");
    expect(override.url.href).toBe("http://127.0.0.1:9000/");
    expect(override.planSha256).toBe(patrolPlanHash(base()));
    expect(() => checkPatrolPlan(plan, "https://example.com/")).toThrow("VISUAL_CAPTURE_REQUIRES_EXPLICIT_LOCAL_GAME_URL");
  });

  test("基线可用性也在预检里说清楚，不用等真跑抛错", () => {
    const check = checkPatrolPlan(plan);
    const matching: PatrolResult = { ...withPerf(false, 10), perf: undefined,
      targetId: check.targetId, targetKind: check.targetKind, planSha256: check.planSha256 };
    expect(checkPatrolBaseline(check, matching)).toEqual([]);
    expect(checkPatrolBaseline(check, { ...matching, targetId: "other-project" }).join("\n")).toContain("不能跨项目对照");
    expect(checkPatrolBaseline(check, { ...matching, targetKind: "external-game" }).join("\n")).toContain("目标类型");
    expect(checkPatrolBaseline(check, { ...matching, planSha256: sha256("other-plan") }).join("\n")).toContain("不是同一个测试");
    expect(checkPatrolBaseline(check, { ...matching, status: "incomplete" }).join("\n")).toContain("不能用缺失的覆盖宣称问题已修复");
    // 四条判据与 runPatrol 抛的错误码一一对应，缺一条就会出现「预检说没事、真跑却炸」
    expect(checkPatrolBaseline(check, { ...matching, targetId: "x", status: "incomplete" })).toHaveLength(2);
  });
});

describe("0.2 新字段全部可选：旧计划与旧结果仍然合法且可比", () => {
  test("0.1 结果不带 runtime/perf/errorClasses 也能过 Schema", () => {
    const legacy: PatrolResult = { ...withPerf(false, 10) };
    delete legacy.runtime; delete legacy.perf;
    legacy.version = "0.1";
    expect(PatrolResultSchema.parse(legacy).version).toBe("0.1");
  });

  test("0.1 计划换构建地址仍可比较，加 urlParams 才改变计划哈希", () => {
    const parsed = base();
    expect(patrolPlanHash(parsed)).toBe(patrolPlanHash({ ...parsed, url: "http://localhost:9000/", buildLabel: "b" }));
    expect(patrolPlanHash(parsed)).not.toBe(patrolPlanHash({ ...parsed, urlParams: ["level"] }));
    expect(() => PatrolPlanSchema.parse({ ...plan, perf: { sampleMs: 10 } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, urlParams: ["bad key"] })).toThrow();
  });
});

describe("新错误码有候选修法，且不假装已经定位到根因", () => {
  test("每条至少一个候选、至多三个，rootCauseConfirmed 一律为 false", () => {
    for (const code of ["PERF_BUDGET_EXCEEDED", "PERF_REGRESSION", "WEBGL_CONTEXT_LOST",
      "CANVAS_MISSING", "SOFTWARE_RENDERER", "FINDINGS_TRUNCATED"] as const) {
      const methods = remediation(code);
      expect(methods.length, `${code} 缺少候选修法`).toBeGreaterThanOrEqual(1);
      expect(methods.length).toBeLessThanOrEqual(3);
      for (const method of methods) {
        expect(method.rootCauseConfirmed, `${code} 不得宣称已确认根因`).toBe(false);
        expect(method.scope.trim().length).toBeGreaterThan(0);
        expect(method.verify.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe("报告把种类数与发生次数分开写，并显式声明截断", () => {
  test("0.2 报告含运行期身份、帧时间、错误类指纹与截断提示", () => {
    const result = withPerf(true, 40);
    result.errorClasses = 2;
    result.coverage = { ...result.coverage, frameTiming: true, findingsTruncated: true };
    result.findings = [{ fingerprint: sha256("console"), code: "CONSOLE_ERROR", severity: "high",
      location: "console", observed: "同类合并 3 次", expected: "无脚本异常", occurrences: 3,
      signature: errorSignature("TypeError: cannot read x"), excerpt: redactErrorText("TypeError: cannot read x"),
      methods: remediation("CONSOLE_ERROR") }];
    result.comparison = { ...result.comparison, perf: comparePatrolPerf(result, withPerf(false, 10)) };
    const text = patrolMarkdown(PatrolResultSchema.parse(result));
    for (const term of ["异常条目 1 条，其中报错类 2 类、原始事件 3 次", "两者不能混读", "已被截断",
      "## 运行期身份", "## 帧时间", "错误类指纹：", "脱敏摘要：", "不作为硬件性能结论",
      "帧时间：incomparable"]) {
      expect(text, `报告缺少「${term}」`).toContain(term);
    }
  });
});
