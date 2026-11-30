import { describe, expect, test } from "vitest";
import { comparePatrol, patrolPlanHash } from "../packages/runner/src/patrol.ts";
import { PatrolPlanSchema, type PatrolResult } from "../packages/runner/src/patrol-schema.ts";
import { patrolMarkdown, remediation } from "../packages/runner/src/patrol-report.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import plan from "../examples/patrol-self-test.json";

const sample = (): PatrolResult => ({
  version: "0.1", tool: "PlayRaanger", targetId: "tool-self", targetKind: "tool-self-test", buildLabel: "a",
  planSha256: sha256("same-plan"), startedAt: new Date().toISOString(), elapsedMs: 1, status: "issues-found",
  actions: [{ index: 0, type: "assert-visible", location: "#canvas", status: "passed", screenshot: "frame-001.png" }],
  assertionsExecuted: 1, evidence: [],
  findings: [{ fingerprint: sha256("resource"), code: "RESOURCE_HTTP_ERROR", severity: "high",
    location: "resource-ab.png", observed: "HTTP 404", expected: "200", occurrences: 1,
    methods: remediation("RESOURCE_HTTP_ERROR") }],
  comparison: { status: "not-requested", baselineSha256: null, introduced: [], persistent: [], notObservedThisRun: [] },
  coverage: { browserInteraction: true, runtimeErrors: true, resourceResponses: true, visualSemantics: false,
    saveMigration: false, nativePlatforms: false, modifiesSource: false, modelCalled: false },
  limitations: ["未测试全部玩法。"],
});
describe("通用巡检计划、项目边界与对照报告", () => {
  test("计划校验且换构建地址仍可比较，换步骤不能", () => {
    const parsed = PatrolPlanSchema.parse(plan);
    expect(patrolPlanHash(parsed)).toBe(patrolPlanHash({ ...parsed, url: "http://localhost:9000/", buildLabel: "b" }));
    expect(patrolPlanHash(parsed)).not.toBe(patrolPlanHash({ ...parsed, targetId: "different-project" }));
    expect(() => PatrolPlanSchema.parse({ ...plan, shell: "arbitrary" })).toThrow();
  });
  test("不同项目、不同覆盖、未完成的基线均不允许宣称无回归", () => {
    expect(() => comparePatrol(sample(), { ...sample(), targetId: "old-game" })).toThrow("INCOMPATIBLE");
    expect(() => comparePatrol(sample(), { ...sample(), planSha256: sha256("different") })).toThrow("INCOMPATIBLE");
    expect(() => comparePatrol(sample(), { ...sample(), status: "incomplete" })).toThrow("INCOMPLETE");
  });
  test("明确分开新增、持续、本次未再观察到", () => {
    const current = sample();
    const baseline = sample();
    current.findings = [{ ...current.findings[0]!, fingerprint: sha256("new") }];
    const comparison = comparePatrol(current, baseline);
    expect(comparison.introduced).toEqual([sha256("new")]);
    expect(comparison.notObservedThisRun).toEqual([sha256("resource")]);
    expect(comparison.persistent).toEqual([]);
  });
  test("报告具体列测试、问题、至少两条候选修法、范围与未测，不假装视觉观察", () => {
    const text = patrolMarkdown(sample());
    for (const term of ["具体测了什么", "检查到了什么", "HTTP 404", "改动范围", "原因尚未确认", "未测", "模型调用：0"]) {
      expect(text).toContain(term);
    }
    expect(sample().findings[0]!.methods).toHaveLength(2);
    expect(text).toContain("不替换角色或地图");
  });
});
