import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildLedger, classifyRun } from "../packages/runner/src/dashboard.ts";
import { buildValue, runValue } from "../packages/runner/src/value.ts";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

async function runDir(root: string, name: string): Promise<string> {
  const dir = join(root, "runs", name);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function writeJson(dir: string, name: string, value: unknown): Promise<string> {
  const text = JSON.stringify(value, null, 2);
  await writeFile(join(dir, name), text);
  return text;
}

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "value-"));
  await mkdir(join(root, "runs"), { recursive: true });
  return root;
}

const REPRO_ID = "repro-abcdef123456";

async function fullCorpus(root: string): Promise<void> {
  await writeJson(await runDir(root, "case-1"), "result.json", { status: "DEFECT_CONFIRMED", modelCalls: 3 });
  await writeJson(await runDir(root, "case-2"), "result.json", { status: "GAME_TERMINATED", modelCalls: 2 });
  await writeJson(await runDir(root, "repro-1"), "repro.json", {
    id: REPRO_ID, target: { game: "grid-fixture", platform: "webgl", buildHash: "a".repeat(64) },
    expected: { ruleIds: ["chest.no_duplicate_reward"] },
  });
  await writeJson(await runDir(root, "repro-replay-1"), "verdict.json", {
    reproId: REPRO_ID, state: "same", matched: 6, total: 6,
  });
  await writeJson(await runDir(root, "repair-1"), "verification.json", {
    reproId: REPRO_ID, provenance: "model-selected-recipe", acceptancePassed: true,
  });
  await writeJson(await runDir(root, "repair-2"), "verification.json", {
    provenance: "deterministic-recipe (not AI)", acceptancePassed: true,
  });
  await writeJson(await runDir(root, "coverage-1"), "report.json", {
    status: "covered",
    targetId: "grid-fixture",
    scopeSha256: "a".repeat(64),
    space: { declared: 59, visited: 3, percent: 5.1, completedCells: 0 },
    actionTypes: { declared: 6, visited: 2, percent: 33.3 },
    interactables: { declared: 2, visited: 1, percent: 50 },
    traces: { consumed: 21, steps: 84, completedRuns: 0 },
    variety: { distinctStateHashes: 5, distinctCaseStates: 5 },
    unverified: [],
    mismatches: [],
    floors: null,
    floorBreaches: [],
    provenance: "人工核对 model.ts 得到分母",
  });
}

describe("价值口径汇总（只读，不新增事实）", () => {
  test("空语料：全部未提供，不写 0", async () => {
    const root = await emptyRoot();
    const report = await buildValue(root, "runs");
    expect(report.corpus.collected).toBe(0);
    expect(report.funnel.confidence).toBe("unverified");
    expect(report.coverage.confidence).toBe("unverified");
    expect(report.coverage.card.status).toBe("empty");
    expect(report.regression.confidence).toBe("unverified");
    expect(report.regression.baseline).toBeNull();
    expect(report.cost.confidence).toBe("unverified");
    expect(report.cost.confirmedDefects).toBeNull();
    expect(report.cost.totalModelCalls).toBeNull();
    expect(report.cost.callsPerConfirmedDefect).toBeNull();
    expect(report.cost.money).toBeNull();
  });

  test("完整语料：漏斗/覆盖复用看板卡片，成本带 sha256 pedigree", async () => {
    const root = await emptyRoot();
    await fullCorpus(root);
    const report = await buildValue(root, "runs");
    const ledger = await buildLedger(root, "runs");

    expect(report.funnel.card).toEqual(ledger.funnel);
    expect(report.funnel.card.conclusion).toContain("发现 3");
    expect(report.funnel.confidence).toBe("verified");
    expect(report.funnel.chains).toBeGreaterThanOrEqual(1);
    expect(report.coverage.card).toEqual(ledger.cards.find(card => card.id === "coverage"));
    expect(report.coverage.confidence).toBe("verified");

    expect(report.cost.confidence).toBe("verified");
    expect(report.cost.cases).toBe(2);
    expect(report.cost.casesReadable).toBe(2);
    expect(report.cost.confirmedDefects).toBe(1);
    expect(report.cost.totalModelCalls).toBe(5);
    expect(report.cost.callsPerConfirmedDefect).toBe(5);
    expect(report.cost.money).toBeNull();
    const sample = report.cost.samples.find(entry => entry.runId === "case-1")!;
    const text = await readFile(join(root, "runs", "case-1", "result.json"), "utf8");
    expect(sample.sha256).toBe(sha256(text));
    expect(sample.status).toBe("DEFECT_CONFIRMED");
    expect(sample.modelCalls).toBe(3);

    expect(report.cost.repairs.total).toBe(2);
    expect(report.cost.repairs.withReproId).toBe(1);
    expect(report.cost.repairs.withoutReproId).toBe(1);
    expect(report.cost.repairs.modelRecipe).toBe(1);
    expect(report.cost.repairs.deterministicRecipe).toBe(1);
    expect(report.regression.replay).toEqual({ pass: 1, fail: 0, unknown: 0 });
  });

  test("result.json 损坏：partial，调用总数不给残缺合计", async () => {
    const root = await emptyRoot();
    const dir = await runDir(root, "case-broken");
    await writeFile(join(dir, "result.json"), "{ not json");
    await writeJson(await runDir(root, "case-ok"), "result.json", { status: "DEFECT_CONFIRMED", modelCalls: 4 });
    const report = await buildValue(root, "runs");
    expect(report.cost.confidence).toBe("partial");
    expect(report.cost.casesUnreadable).toEqual(["case-broken"]);
    expect(report.cost.casesReadable).toBe(1);
    expect(report.cost.totalModelCalls).toBeNull();
    expect(report.cost.callsPerConfirmedDefect).toBeNull();
    expect(report.cost.note).toContain("result.json");
  });

  test("缺 modelCalls 字段：总数未提供，不拿 0 顶替", async () => {
    const root = await emptyRoot();
    await writeJson(await runDir(root, "case-1"), "result.json", { status: "DEFECT_CONFIRMED" });
    const report = await buildValue(root, "runs");
    expect(report.cost.confidence).toBe("partial");
    expect(report.cost.confirmedDefects).toBe(1);
    expect(report.cost.totalModelCalls).toBeNull();
    expect(report.cost.note).toContain("modelCalls");
  });

  test("没有确认缺陷：每缺陷调用次数无意义，记未提供", async () => {
    const root = await emptyRoot();
    await writeJson(await runDir(root, "case-1"), "result.json", { status: "GAME_TERMINATED", modelCalls: 2 });
    const report = await buildValue(root, "runs");
    expect(report.cost.confidence).toBe("verified");
    expect(report.cost.confirmedDefects).toBe(0);
    expect(report.cost.totalModelCalls).toBe(2);
    expect(report.cost.callsPerConfirmedDefect).toBeNull();
  });

  test("带基线：回归节复用看板比较；不带基线不给回归结论", async () => {
    const root = await emptyRoot();
    await fullCorpus(root);
    const baseline = await buildLedger(root, "runs");
    const withBaseline = await buildValue(root, "runs", { baseline, baselineSource: "ledger.json" });
    expect(withBaseline.regression.baseline).not.toBeNull();
    expect(withBaseline.regression.baseline!.source).toBe("ledger.json");
    expect(["verified", "partial"]).toContain(withBaseline.regression.confidence);
    const without = await buildValue(root, "runs");
    expect(without.regression.baseline).toBeNull();
    expect(without.regression.confidence).toBe("unverified");
    expect(without.regression.note).toContain("未提供基线");
  });

  test("runValue 写 value.json + value.sha256；value 运行归 info 不进判定", async () => {
    const root = await emptyRoot();
    await fullCorpus(root);
    const result = await runValue(root, "runs");
    const text = await readFile(result.file, "utf8");
    expect(result.sha256).toBe(sha256(text));
    expect(await readFile(join(result.directory, "value.sha256"), "utf8")).toBe(`${result.sha256}\n`);
    expect(result.cost.money).toBeNull();
    expect(classifyRun("value-1794")).toBe("value");
    const ledger = await buildLedger(root, "runs");
    const valueRun = ledger.runs.find(record => record.id.startsWith("value-"))!;
    expect(valueRun.kind).toBe("value");
    expect(valueRun.status).toBe("info");
  });

  test("非法 limit 与非法基线沿用看板错误码，不新增", async () => {
    const root = await emptyRoot();
    await expect(buildValue(root, "runs", { limit: 0 })).rejects.toThrow("DASHBOARD_LIMIT_INVALID");
    const bad = join(root, "bad-baseline.json");
    await writeFile(bad, JSON.stringify({ tool: "other" }));
    await expect(runValue(root, "runs", { baseline: bad })).rejects.toThrow("DASHBOARD_BASELINE_INVALID");
  });
});