import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  BudgetPlanSchema, evaluateBudget, predictItem, runPreflightBudget, type BudgetPlan,
} from "../packages/runner/src/preflight-budget.ts";

const plan = (items: BudgetPlan["items"], budgetMb: number | null = null): BudgetPlan => ({
  version: "0.1", targetId: "fixture", budgetMb, items,
});

const texture = (name: string, width: number, height: number, format: string, mipmaps = false) => ({
  kind: "texture" as const, name, width, height, format, mipmaps,
});

describe("包体增量预测（T2.2 / D13）", () => {
  test("BC1 2048² = 2 MiB；四张 = 8 MiB（历史校准案例）", () => {
    const one = predictItem(texture("a", 2048, 2048, "bc1"));
    expect(one.bytes).toBe(2_097_152);
    const four = evaluateBudget(plan([1, 2, 3, 4].map(index => texture(`t${index}`, 2048, 2048, "bc1"))));
    expect(four.totalBytes).toBe(8_388_608);
    expect(four.totalMib).toBe(8);
  });

  test("mipmap 按 4/3 放大", () => {
    const noMip = predictItem(texture("a", 1024, 1024, "rgba32"));
    const mip = predictItem(texture("a", 1024, 1024, "rgba32", true));
    expect(noMip.bytes).toBe(4_194_304);
    expect(mip.bytes).toBe(Math.ceil(4_194_304 * 4 / 3));
  });

  test("模型字节 = 顶点×属性 + 索引×索引宽", () => {
    const mesh = predictItem({
      kind: "mesh", name: "m", vertices: 1000, attributesBytes: 32, indices: 3000, indexBytes: 2,
    });
    expect(mesh.bytes).toBe(1000 * 32 + 3000 * 2);
  });

  test("超预算判红，未给预算只报告", () => {
    const items = [texture("a", 2048, 2048, "bc1")];
    expect(evaluateBudget(plan(items, 1)).overBudget).toBe(true);
    expect(evaluateBudget(plan(items, 10)).overBudget).toBe(false);
    expect(evaluateBudget(plan(items, null)).overBudget).toBe(false);
  });

  test("未知格式明确报错，不猜", () => {
    expect(() => predictItem(texture("a", 64, 64, "quantum"))).toThrow("BUDGET_FORMAT_UNKNOWN");
  });

  test("真实落盘：超预算退出码语义由 overBudget 决定", async () => {
    const root = await mkdtemp(join(tmpdir(), "budget-"));
    const path = join(root, "plan.json");
    await writeFile(path, JSON.stringify(BudgetPlanSchema.parse(plan([texture("a", 2048, 2048, "bc1")], 1))));
    const result = await runPreflightBudget(path, root);
    expect(result.overBudget).toBe(true);
    expect(result.report.totalMib).toBe(2);
  });

  test("空清单明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "budget-"));
    const path = join(root, "plan.json");
    await writeFile(path, JSON.stringify(plan([])));
    await expect(runPreflightBudget(path, root)).rejects.toThrow("BUDGET_PLAN_EMPTY");
  });
});
