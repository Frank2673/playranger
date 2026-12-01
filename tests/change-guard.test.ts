import { describe, expect, test } from "vitest";
import { assessChange } from "../packages/runner/src/change-guard.ts";
import { DesignContractSchema, type DesignContract } from "../packages/runner/src/design-contract.ts";
const contract: DesignContract = {
  version: "0.1", gameId: "real-game", target: "real-game", intentStatus: "user-approved",
  desiredExperience: "保持已确认的角色与场景，只修奖励错误，不替换为方块。",
  forbiddenChanges: ["禁止改地图和角色"], preserve: ["地图", "角色", "输入"],
  references: [], changeBudget: {
    allowedFiles: ["game/reward.ts"], protectedFiles: ["game/map.ts", "test/oracle.ts"],
    maxFiles: 1, maxChangedLines: 20, requiredChecks: ["original", "input", "visual-preservation"],
  },
};
const changes = [{ path: "game/reward.ts", before: "old", after: "new" }];
const checks = ["original", "input", "visual-preservation"].map(id =>
  ({ id, before: id === "original" ? "fail" as const : "pass" as const, after: "pass" as const }));
describe("按需修改和正常行为防回归", () => {
  test("用户未确认时不批准，即使功能测试全过", () => {
    expect(assessChange({ ...contract, intentStatus: "needs-user-confirmation" }, changes, checks).status).toBe("blocked");
  });
  test("修好目标但把原来输入改坏时仍然阻止", () => {
    const result = assessChange(contract, changes, checks.map(check =>
      check.id === "input" ? { ...check, after: "fail" } : check));
    expect(result.blockers).toContain("REGRESSION:input");
  });
  test("擅改角色/地图、越界文件和超预算不能通过", () => {
    const result = assessChange(contract, [...changes, { path: "game/map.ts", before: "detailed", after: "blocks" }], checks);
    expect(result.blockers).toContain("PROTECTED_FILE:game/map.ts");
    expect(result.blockers).toContain("FILE_BUDGET_EXCEEDED");
  });
  test("未跑视觉保留检查不能当作无回归", () => {
    expect(assessChange(contract, changes, checks.filter(check => check.id !== "visual-preservation")).blockers)
      .toContain("REQUIRED_CHECK_NOT_PASSED:visual-preservation");
  });
  test("所有已声明检查通过后也只是待人工审阅，不写源码", () => {
    const result = assessChange(contract, changes, checks);
    expect(result.status).toBe("checks-passed-pending-human-review");
    expect(result.executionAuthorized).toBe(false);
  });
  test("保守行数上限、重复检查和保护范围冲突被识别", () => {
    expect(assessChange({ ...contract, changeBudget: { ...contract.changeBudget, maxChangedLines: 1 } }, changes, checks).blockers)
      .toContain("LINE_BUDGET_EXCEEDED");
    expect(assessChange(contract, changes, [...checks, checks[0]!]).blockers).toContain("DUPLICATE_CHECK:original");
    expect(() => DesignContractSchema.parse({ ...contract, changeBudget: {
      ...contract.changeBudget, protectedFiles: ["game/reward.ts"],
    } })).toThrow();
  });
});
