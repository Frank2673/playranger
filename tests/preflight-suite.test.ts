import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runPreflightSuite } from "../packages/runner/src/preflight-suite.ts";

const plan = (budgetMb: number, textures: number) => ({
  version: "0.1", targetId: "fixture", budgetMb,
  items: Array.from({ length: textures }, (_, index) => ({
    kind: "texture", name: `t${index}`, width: 2048, height: 2048, format: "bc1",
  })),
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "suite-"));
  const proj = join(root, "proj");
  await mkdir(join(proj, "Assets"), { recursive: true });
  return root;
}

describe("体检套件（T2.2 / D15）", () => {
  test("只启用包体预测：一个阶段执行，产物归入同一目录", async () => {
    const root = await project();
    const planPath = join(root, "plan.json");
    await writeFile(planPath, JSON.stringify(plan(15, 4)));
    const result = await runPreflightSuite({
      projectRoot: join(root, "proj"), budgetPlan: planPath,
    }, root);
    const ran = result.stages.filter(stage => stage.ran);
    expect(ran).toHaveLength(1);
    expect(ran[0]?.name).toBe("budget");
    expect(result.blocking).toBe(false);
    const budget = JSON.parse(await readFile(join(result.directory, "budget.json"), "utf8"));
    expect(budget.totalMib).toBe(8);
  });

  test("超预算即阻塞", async () => {
    const root = await project();
    const planPath = join(root, "plan.json");
    await writeFile(planPath, JSON.stringify(plan(4, 4)));
    const result = await runPreflightSuite({
      projectRoot: join(root, "proj"), budgetPlan: planPath,
    }, root);
    expect(result.stages.find(stage => stage.name === "budget")?.ok).toBe(false);
    expect(result.blocking).toBe(true);
  });

  test("超时即阻塞（预算按 --max-seconds）", async () => {
    const root = await project();
    const planPath = join(root, "plan.json");
    await writeFile(planPath, JSON.stringify(plan(15, 4)));
    const result = await runPreflightSuite({
      projectRoot: join(root, "proj"), budgetPlan: planPath, maxSeconds: 0.001,
    }, root);
    expect(result.budgetExceeded).toBe(true);
    expect(result.blocking).toBe(true);
  });

  test("与基线对比：新增资产即阻塞", async () => {
    const root = await project();
    const proj = join(root, "proj");
    const planA = join(root, "a.json");
    const planB = join(root, "b.json");
    await writeFile(planA, JSON.stringify(plan(15, 2)));
    await writeFile(planB, JSON.stringify(plan(15, 3)));
    const first = await runPreflightSuite({ projectRoot: proj, budgetPlan: planA }, root);
    const second = await runPreflightSuite({
      projectRoot: proj, budgetPlan: planB, baselineDir: first.directory,
    }, root);
    expect(second.diff?.comparable).toBe(true);
    expect(second.diff?.introduced).toHaveLength(1);
    expect(second.blocking).toBe(true);
  });

  test("未启用任何阶段明确报错", async () => {
    const root = await project();
    await expect(runPreflightSuite({ projectRoot: join(root, "proj") }, root))
      .rejects.toThrow("SUITE_NO_STAGE");
  });
});
