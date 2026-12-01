import { describe, expect, test } from "vitest";
import {
  checkPatrolPlan, evaluateResourceTruth, normalizeMime, patrolPlanHash,
  type ResourceObservation,
} from "../packages/runner/src/patrol.ts";
import {
  PatrolFindingSchema, PatrolPlanSchema, PatrolResultSchema, type PatrolResult,
} from "../packages/runner/src/patrol-schema.ts";
import { patrolMarkdown, remediation } from "../packages/runner/src/patrol-report.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import plan from "../examples/patrol-self-test.json";

const PINNED_HASH = "24026ab87e70167589933e4d9294efaeadea19dec5d09a50af3451f1f9d6d4e8";
const TRUTH_CODES = ["REQUIRED_RESOURCE_MISSING", "RESOURCE_TYPE_MISMATCH", "RESOURCE_EMPTY_BODY"] as const;

const obs = (
  pathname: string, status: number, contentType: string,
  byteLength: number | null, bodyError = false,
): ResourceObservation => ({ pathname, status, contentType, byteLength, bodyError });

const sample = (): PatrolResult => ({
  version: "0.1", tool: "PlayRaanger", targetId: "tool-self", targetKind: "tool-self-test", buildLabel: "a",
  planSha256: sha256("same-plan"), startedAt: new Date().toISOString(), elapsedMs: 1, status: "issues-found",
  actions: [{ index: 0, type: "assert-visible", location: "#canvas", status: "passed", screenshot: "frame-001.png" }],
  assertionsExecuted: 1, evidence: [], findings: [],
  comparison: { status: "not-requested", baselineSha256: null, introduced: [], persistent: [], notObservedThisRun: [] },
  coverage: { browserInteraction: true, runtimeErrors: true, resourceResponses: true, visualSemantics: false,
    saveMigration: false, nativePlatforms: false, modifiesSource: false, modelCalled: false },
  limitations: ["未测试全部玩法。"],
});

describe("资源内容真值：MIME 归一化", () => {
  test("剥离参数、大小写不敏感、空白折叠", () => {
    expect(normalizeMime("image/png")).toBe("image/png");
    expect(normalizeMime("Image/PNG; charset=utf-8")).toBe("image/png");
    expect(normalizeMime("  TEXT/HTML ; charset=UTF-8 ")).toBe("text/html");
    expect(normalizeMime("application/json; boundary=x; charset=utf-8")).toBe("application/json");
    expect(normalizeMime("")).toBe("");
  });
});

describe("三码判定（纯逻辑单测，不冒充需要浏览器的 e2e）", () => {
  const required = [
    { path: "/assets/good.png", mime: "image/png" },
    { path: "/assets/wrong.png", mime: "image/png" },
    { path: "/assets/empty.png", mime: "image/png" },
    { path: "/assets/never.png", mime: "image/png" },
  ];
  const observations = [
    obs("/assets/good.png", 200, "image/png", 1234),
    obs("/assets/wrong.png", 200, "text/html; charset=utf-8", 512),
    obs("/assets/empty.png", 200, "image/png", 0),
  ];

  test("四条声明同时得到一条健康 + 三类异常 + 一条缺失，汇总数字一致", () => {
    const summary = evaluateResourceTruth(required, observations);
    expect(summary.required).toBe(4);
    expect(summary.observed).toBe(3);
    expect(summary.missing).toBe(1);
    expect(summary.typeMismatch).toBe(1);
    expect(summary.emptyBody).toBe(1);
    expect(summary.captureIncomplete).toBe(0);
    expect(summary.verdicts.map(item => item.code)).toEqual([
      null, "RESOURCE_TYPE_MISMATCH", "RESOURCE_EMPTY_BODY", "REQUIRED_RESOURCE_MISSING",
    ]);
  });

  test("observed 写实际 MIME 与字节长度，expected 写声明值，都不写正文", () => {
    const summary = evaluateResourceTruth(required, observations);
    const mismatch = summary.verdicts[1]!;
    expect(mismatch.observed).toContain("text/html");
    expect(mismatch.observed).toContain("512 字节");
    expect(mismatch.expected).toContain("image/png");
    expect(summary.verdicts[2]!.observed).toContain("0 字节");
    expect(summary.verdicts[3]!.expected).toContain("image/png");
    for (const verdict of summary.verdicts) {
      expect(verdict.observed.length).toBeLessThanOrEqual(1200);
      expect(verdict.expected.length).toBeLessThanOrEqual(1200);
    }
  });

  test("path 精确匹配：只差一个后缀的路径不能顶替", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/assets/hero.png", mime: "image/png" }],
      [obs("/assets/hero.png.bak", 200, "image/png", 999)],
    );
    expect(summary.missing).toBe(1);
    expect(summary.observed).toBe(0);
    expect(summary.verdicts[0]!.code).toBe("REQUIRED_RESOURCE_MISSING");
  });

  test("声明里误写 query 不会命中（path 是 pathname，不含 query）", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png?v=1", mime: "image/png" }],
      [obs("/a.png", 200, "image/png", 10)],
    );
    expect(summary.missing).toBe(1);
  });

  test("MIME 大小写与参数不影响正例（不误报）", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "IMAGE/PNG" }],
      [obs("/a.png", 200, "Image/PNG; charset=binary", 10)],
    );
    expect(summary.typeMismatch).toBe(0);
    expect(summary.emptyBody).toBe(0);
    expect(summary.verdicts[0]!.code).toBeNull();
  });

  test("重试后有一次健康 200 就不判红（不误报）", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }],
      [obs("/a.png", 200, "text/html", 10), obs("/a.png", 200, "image/png", 64)],
    );
    expect(summary.verdicts[0]!.code).toBeNull();
    expect(summary.typeMismatch).toBe(0);
  });

  test("有请求但全非 200：交给 RESOURCE_HTTP_ERROR，不重复判红也不算通过", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }],
      [obs("/a.png", 404, "text/html", 128)],
    );
    expect(summary.observed).toBe(1);
    expect(summary.missing).toBe(0);
    expect(summary.verdicts[0]!.code).toBeNull();
    expect(summary.verdicts[0]!.observed).toContain("404");
  });

  test("body 读取失败标 CAPTURE_INCOMPLETE，且优先于产品缺陷结论", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }],
      [obs("/a.png", 200, "text/html", null, true)],
    );
    expect(summary.captureIncomplete).toBe(1);
    expect(summary.typeMismatch).toBe(0);
    expect(summary.verdicts[0]!.code).toBe("CAPTURE_INCOMPLETE");
  });

  test("空响应体由 Content-Length: 0 确认时判 EMPTY_BODY，并写明证据来源", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }],
      [{ pathname: "/a.png", status: 200, contentType: "image/png",
        byteLength: 0, bodyError: false, contentLengthHeader: 0 }],
    );
    expect(summary.emptyBody).toBe(1);
    expect(summary.captureIncomplete).toBe(0);
    expect(summary.verdicts[0]!.code).toBe("RESOURCE_EMPTY_BODY");
    expect(summary.verdicts[0]!.observed).toContain("Content-Length: 0");
    expect(summary.verdicts[0]!.observed).toContain("不是 body() 实测值");
  });

  test("body 读取失败且响应头没有 0 长度证据时保持 CAPTURE_INCOMPLETE", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }],
      [{ pathname: "/a.png", status: 200, contentType: "image/png",
        byteLength: null, bodyError: true, contentLengthHeader: null }],
    );
    expect(summary.captureIncomplete).toBe(1);
    expect(summary.emptyBody).toBe(0);
    expect(summary.verdicts[0]!.code).toBe("CAPTURE_INCOMPLETE");
  });

  test("整轮没有观测时全部判 MISSING，不静默通过", () => {
    const summary = evaluateResourceTruth(required, []);
    expect(summary.missing).toBe(4);
    expect(summary.observed).toBe(0);
    expect(summary.verdicts.every(item => item.code === "REQUIRED_RESOURCE_MISSING")).toBe(true);
  });

  test("未声明 resources（空 required）时判定层零行为", () => {
    const summary = evaluateResourceTruth([], observations);
    expect(summary).toMatchObject({
      required: 0, observed: 0, missing: 0, typeMismatch: 0, emptyBody: 0, captureIncomplete: 0,
    });
    expect(summary.verdicts).toEqual([]);
  });
});

describe("策略阻断不是产品缺资源", () => {
  test("被 POLICY_RESOURCE_BLOCKED 拦掉的 pathname 不计 MISSING", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/cdn/a.png", mime: "image/png" }], [], new Set(["/cdn/a.png"]),
    );
    expect(summary.missing).toBe(0);
    expect(summary.verdicts[0]!.code).toBeNull();
    expect(summary.verdicts[0]!.observed).toContain("POLICY_RESOURCE_BLOCKED");
  });

  test("只拦掉别的路径时，未被请求的必需资源仍判 MISSING", () => {
    const summary = evaluateResourceTruth(
      [{ path: "/a.png", mime: "image/png" }], [], new Set(["/other.png"]),
    );
    expect(summary.missing).toBe(1);
  });
});

describe("可选字段：旧计划/旧结果不失效，声明后哈希才变", () => {
  const parsed = () => PatrolPlanSchema.parse(plan);

  test("不声明 resources 时 patrolPlanHash 与钉死常量逐字节一致", () => {
    const base = parsed();
    expect("resources" in base).toBe(false);
    expect(patrolPlanHash(base)).toBe(PINNED_HASH);
    expect(checkPatrolPlan(plan).warnings).toEqual([]);
  });

  test("声明 resources 后哈希改变（检查范围变了，是正确行为）", () => {
    const withResources = PatrolPlanSchema.parse({
      ...plan, resources: { required: [{ path: "/a.png", mime: "image/png" }] },
    });
    expect(withResources.resources?.required).toHaveLength(1);
    expect(patrolPlanHash(withResources)).not.toBe(patrolPlanHash(parsed()));
  });

  test("resources 形状非法时 Schema 拒绝（strict / min / max / 空值）", () => {
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { required: [] } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { extra: true } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { required: [{ path: "", mime: "image/png" }] } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { required: [{ path: "/a", mime: "" }] } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { required: [{ path: "/a", mime: "image/png", extra: 1 }] } })).toThrow();
    expect(() => PatrolPlanSchema.parse({ ...plan, resources: { required: Array.from({ length: 33 }, () => ({ path: "/a", mime: "image/png" })) } })).toThrow();
  });

  test("0.1 / 0.2 旧结果不带 resourceContent 与 resourceTruth 仍能过 Schema", () => {
    for (const version of ["0.1", "0.2"] as const) {
      const legacy = { ...sample(), version };
      const validated = PatrolResultSchema.parse(legacy);
      expect(validated.version).toBe(version);
      expect(validated.coverage.resourceContent).toBeUndefined();
      expect(validated.resourceTruth).toBeUndefined();
    }
  });

  test("新结果带 resourceContent 与 resourceTruth 能过 Schema，报告含资源真值小节", () => {
    const current: PatrolResult = {
      ...sample(), version: "0.2",
      coverage: { ...sample().coverage, resourceContent: true },
      resourceTruth: { required: 4, observed: 3, missing: 1, typeMismatch: 1, emptyBody: 1, captureIncomplete: 0 },
    };
    const validated = PatrolResultSchema.parse(current);
    expect(validated.coverage.resourceContent).toBe(true);
    const text = patrolMarkdown(validated);
    for (const term of ["## 资源真值", "声明必需资源 4 条", "整轮命中", "未请求 1 条",
      "MIME 不符 1 条", "空字节 1 条", "不判断美术是否正确"]) {
      expect(text, `报告缺少「${term}」`).toContain(term);
    }
  });

  test("旧结果报告不出现资源真值小节（未声明时零行为）", () => {
    expect(patrolMarkdown(PatrolResultSchema.parse(sample()))).not.toContain("## 资源真值");
  });

  test("3 个新码都能进 PatrolFindingSchema", () => {
    for (const code of TRUTH_CODES) {
      const finding = {
        fingerprint: sha256(code), code, severity: "high", location: "resource-truth:/a.png",
        observed: "x", expected: "y", occurrences: 1, methods: remediation(code),
      };
      expect(PatrolFindingSchema.parse(finding).code).toBe(code);
    }
  });
});

describe("计划预检对 resources 给告警但不判失败", () => {
  test("重复 path 与非法 mime 各给一条 warning，计划仍然 valid", () => {
    const check = checkPatrolPlan({ ...plan, resources: { required: [
      { path: "/a.png", mime: "image/png" },
      { path: "/a.png", mime: "image/png" },
      { path: "/b.png", mime: "not-a-mime" },
    ] } });
    expect(check.valid).toBe(true);
    const text = check.warnings.join("\n");
    expect(text).toContain("重复 path");
    expect(text).toContain('不含 "/"');
  });

  test("合法 resources 不产生额外 warning", () => {
    const check = checkPatrolPlan({ ...plan, resources: { required: [{ path: "/a.png", mime: "image/png" }] } });
    expect(check.warnings).toEqual([]);
  });
});

describe("3 个新码各有可行动修法，且不假称已定位根因", () => {
  test("每条 2–3 个候选，scope/verify 非空，rootCauseConfirmed 恒 false", () => {
    for (const code of TRUTH_CODES) {
      const methods = remediation(code);
      expect(methods.length, `${code} 候选数`).toBeGreaterThanOrEqual(2);
      expect(methods.length).toBeLessThanOrEqual(3);
      for (const method of methods) {
        expect(method.rootCauseConfirmed, `${code} 不得宣称已确认根因`).toBe(false);
        expect(method.scope.trim().length).toBeGreaterThan(0);
        expect(method.verify.trim().length).toBeGreaterThan(0);
        expect(method.change.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test("三个码不是共用同一段笼统兜底文本", () => {
    const titles = TRUTH_CODES.map(code => remediation(code)[0]!.title);
    expect(new Set(titles).size).toBe(3);
    expect(titles.join(" ")).not.toContain("从失败步骤做最小定位");
  });
});
