import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DASHBOARD_RULES,
  MODEL_VIEW_DISCLAIMER,
  buildLedger,
  classifyRun,
  collectRuns,
  readLedgerFile,
  renderDashboard,
  runDashboard,
} from "../packages/runner/src/dashboard.ts";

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

const coverageReport = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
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
  ...overrides,
});

describe("静态看板（L0 → L1 → L2，反幻觉五条）", () => {
  test("按前缀识别运行类型（含 visual / dashboard 自身产物）", () => {
    expect(classifyRun("l6-123")).toBe("l6");
    expect(classifyRun("preflight-budget-1")).toBe("preflight-budget");
    expect(classifyRun("repro-minimize-9")).toBe("repro-minimize");
    expect(classifyRun("visual-abc")).toBe("visual");
    expect(classifyRun("dashboard-1794")).toBe("dashboard");
    expect(classifyRun("不认识的目录")).toBe("other");
  });

  test("空 runs 目录：counts 为 null（未提供），不是 0", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await mkdir(join(root, "runs"), { recursive: true });
    const ledger = await buildLedger(root, "runs");
    expect(ledger.corpus.scanned).toBe(0);
    expect(ledger.corpus.collected).toBe(0);
    expect(ledger.counts).toBeNull();
    expect(ledger.cards.every(card => card.status === "empty")).toBe(true);
    const html = renderDashboard(ledger);
    expect(html).toContain("共 0 个运行");
    expect(html).toContain("未提供");
    expect(html).toContain(DASHBOARD_RULES[1]!);
  });

  test("判不出状态写 unknown，不默认 pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await runDir(root, "glyph-audit-1");
    const records = await collectRuns(root, "runs");
    expect(records[0]?.status).toBe("unknown");
    expect(records[0]?.statusSource).toBeNull();
  });

  test("真实产物归到 pass/fail 并带证据哈希", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "glyph-audit-2");
    await writeFile(join(dir, "glyph.json"), JSON.stringify({ missing: [] }));
    const records = await collectRuns(root, "runs");
    expect(records[0]?.status).toBe("pass");
    expect(records[0]?.statusSource).toBe("glyph.json missing");
    expect(records[0]?.evidence[0]?.name).toBe("glyph.json");
    expect(records[0]?.evidence[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test("失败产物判 fail（overBudget / blocking）", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "preflight-budget-3");
    await writeFile(join(dir, "budget.json"), JSON.stringify({ totalMib: 20, overBudget: true }));
    const records = await collectRuns(root, "runs");
    expect(records[0]?.status).toBe("fail");
    expect(records[0]?.summary).toContain("20");
  });

  test("freeze 按 manifest.ok 判 pass/fail，journal 记 info", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(root, "freeze-20261109-1"), "manifest.json", {
      ok: false, version: "0.1.0", gitRev: "abc1234",
    });
    await writeJson(await runDir(root, "journal-abc"), "initial_state.json", { protocolVersion: "0.1" });
    const records = await collectRuns(root, "runs");
    const freeze = records.find(record => record.kind === "freeze")!;
    expect(freeze.status).toBe("fail");
    expect(freeze.statusSource).toBe("manifest.json ok");
    expect(freeze.summary).toContain("0.1.0");
    expect(records.find(record => record.kind === "journal")?.status).toBe("info");
  });

  test("覆盖率卡片：数字带 sha256 pedigree，聚合给公式与样本", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "coverage-1");
    const text = await writeJson(dir, "report.json", coverageReport());
    await writeFile(join(dir, "report.sha256"), `${sha256(text)}\n`);

    const ledger = await buildLedger(root, "runs");
    const card = ledger.cards.find(entry => entry.id === "coverage")!;
    expect(card.status).toBe("ok");
    expect(card.metrics[0]?.value).toBe(5.1);
    expect(card.metrics[3]?.value).toBe(84);
    expect(card.metrics[0]?.pedigree?.field).toBe("space.percent");
    expect(card.metrics[0]?.pedigree?.sha256).toBe(sha256(text));
    expect(card.formula).toContain("分母");
    expect(card.sample).toEqual(["coverage-1"]);
    expect(ledger.integrity.checked).toBe(1);
    expect(ledger.integrity.failed).toBe(0);

    const html = renderDashboard(ledger);
    expect(html).toContain("space.percent");
    expect(html).toContain(sha256(text));
    expect(html).toContain("5.1%");
  });

  test("缺字段写「未提供」，不写 0", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "coverage-2");
    await writeJson(dir, "report.json", { status: "covered", targetId: "x" });

    const ledger = await buildLedger(root, "runs");
    const card = ledger.cards.find(entry => entry.id === "coverage")!;
    expect(card.metrics[0]?.value).toBeNull();
    expect(card.metrics[0]?.pedigree?.sha256).toMatch(/^[a-f0-9]{64}$/);
    const html = renderDashboard(ledger);
    expect(html).toContain("未提供");
    expect(html).not.toContain('class="v">0%');
  });

  test("sidecar 哈希不符：卡片降级为 unknown，并记入完整性失败", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "coverage-3");
    await writeJson(dir, "report.json", coverageReport());
    await writeFile(join(dir, "report.sha256"), `${"0".repeat(64)}\n`);

    const ledger = await buildLedger(root, "runs");
    expect(ledger.integrity.failed).toBe(1);
    const card = ledger.cards.find(entry => entry.id === "coverage")!;
    expect(card.status).toBe("unknown");
    expect(renderDashboard(ledger)).toContain("证据校验失败");
  });

  test("不可比时不画趋势；两个同 label 样本才画线", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const first = await runDir(root, "perf-gate-1");
    await writeJson(first, "perf.json", { label: "build-A", stats: { p95Ms: 7, samples: 240, stalls: 0 }, blocking: false });

    let ledger = await buildLedger(root, "runs");
    expect(ledger.trends[0]?.comparable).toBe(false);
    expect(ledger.trends[0]?.min).toBeNull();
    let html = renderDashboard(ledger);
    expect(html).toContain("不构成趋势");
    expect(html).not.toContain("<svg");

    const second = await runDir(root, "perf-gate-2");
    await writeJson(second, "perf.json", { label: "build-A", stats: { p95Ms: 9, samples: 240, stalls: 0 }, blocking: false });

    ledger = await buildLedger(root, "runs");
    expect(ledger.trends[0]?.comparable).toBe(true);
    expect(ledger.trends[0]?.min).toBe(7);
    expect(ledger.trends[0]?.max).toBe(9);
    html = renderDashboard(ledger);
    expect(html).toContain("<polyline");
    expect(html).toContain("7–9ms");
  });

  test("缺陷漏斗给计数、公式与样本", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const caseDir = await runDir(root, "case-1");
    await writeJson(caseDir, "result.json", { status: "FAIL", steps: [{}, {}] });
    const replay = await runDir(root, "repro-replay-1");
    await writeJson(replay, "verdict.json", { state: "same", matched: 3, total: 3 });
    const minimize = await runDir(root, "repro-minimize-1");
    await writeJson(minimize, "result.json", { verifiedSame: true, originalLength: 9, minimizedLength: 3 });

    const ledger = await buildLedger(root, "runs");
    expect(ledger.funnel.metrics.map(entry => entry.value)).toEqual([1, 1, 1, 0]);
    expect(ledger.funnel.formula).toContain("verdict.json");
    expect(ledger.funnel.sample).toContain("case-1");
    expect(ledger.funnel.sample).toContain("repro-replay-1");
    expect(renderDashboard(ledger)).toContain("缺陷漏斗");
  });

  test("模型文字只作附注，标注「模型观点，非证据」，不计入 pass/fail", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "visual-1");
    await writeJson(dir, "visual-evidence.json", { version: "0.1", frames: [], modelNote: "画面看起来正常" });

    const ledger = await buildLedger(root, "runs");
    expect(ledger.annotations).toHaveLength(1);
    expect(ledger.annotations[0]?.text).toBe("画面看起来正常");
    expect(ledger.annotations[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(ledger.counts).toEqual({ pass: 0, fail: 0, unknown: 0, info: 1 });
    const html = renderDashboard(ledger);
    expect(html).toContain(MODEL_VIEW_DISCLAIMER);
    expect(html).toContain("画面看起来正常");
  });

  test("asset-truth / impact 有专用状态判定，不再落到「未识别」", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const asset = await runDir(root, "asset-truth-1");
    await writeJson(asset, "ledger.json", {
      status: "wired", targetId: "grid-fixture", contractSha256: "b".repeat(64),
      summary: { objects: 6, wired: 6, contractViolations: 0, unverified: 0, declaredPrimitive: 0, findings: 0, high: 0 },
    });
    const impact = await runDir(root, "impact-1");
    await writeJson(impact, "report.json", {
      status: "resolved", changed: ["a.ts"],
      graph: { files: 2, edges: 1, tests: 3, externalSpecifiers: 0 },
      runtime: { modules: 1, tests: ["t1", "t2"], totalTests: 3, ratio: 66.7 },
      compile: { modules: 1 }, contracts: [], alwaysRun: [], unresolved: [],
      fullSuiteRequired: false, limits: [],
    });

    const ledger = await buildLedger(root, "runs");
    const assetCard = ledger.cards.find(entry => entry.id === "asset-truth")!;
    expect(assetCard.status).toBe("ok");
    expect(assetCard.metrics[0]?.value).toBe(6);
    const impactCard = ledger.cards.find(entry => entry.id === "impact")!;
    expect(impactCard.status).toBe("ok");
    expect(impactCard.metrics[0]?.value).toBe(66.7);
    expect(ledger.runs.map(record => record.summary)).not.toContain("未识别的产物类型");
  });

  test("reflect 卡片：verdict/聚类/回归/重试只读搬运，HTML 渲染", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "reflect-1");
    await writeJson(dir, "reflect.json", {
      verdict: "fail", status: "DEFECT_CONFIRMED",
      provider: { mode: "baseline", model: "rule-explorer-v1 (not AI)" },
      actions: 4, checks: 16, violations: 1,
      clusters: [{ ruleId: "chest.reward.once", occurrences: 1, steps: [4], actionIds: ["action-4"], examples: [] }],
      regression: {
        new: [], resolved: [],
        persistent: [{ ruleId: "chest.reward.once", baselineOccurrences: 1, currentOccurrences: 1, trend: "unchanged" }],
        notRechecked: [], checkSurfaceChanged: false,
      },
      retryRecommended: false, retryReason: "已确认规则违例，应进修复流程。",
      limitations: [], source: { case: "case-x", baseline: "case-y" },
    });
    expect(classifyRun("reflect-1")).toBe("reflect");
    const ledger = await buildLedger(root, "runs");
    const card = ledger.cards.find(entry => entry.id === "reflect")!;
    expect(card.status).toBe("blocked");
    expect(card.metrics[0]?.value).toBe(1);
    expect(card.metrics.find(m => m.label === "回归仍在")?.value).toBe(1);
    expect(card.metrics.find(m => m.label === "重试建议")?.value).toBe("不建议重跑");
    expect(card.sample).toEqual(["reflect-1"]);
    const record = ledger.runs.find(entry => entry.kind === "reflect")!;
    expect(record.status).toBe("fail");
    expect(record.summary).toContain("clusters=1");
    expect(renderDashboard(ledger)).toContain("反思 / 回归");
  });

  test("HTML 离线自包含：CSP、无外链、无 @import", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "coverage-4");
    await writeJson(dir, "report.json", coverageReport());
    const html = renderDashboard(await buildLedger(root, "runs"));
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("视图层不产生新事实");
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+href=/);
    expect(html).not.toContain("@import");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
    for (const rule of DASHBOARD_RULES) expect(html).toContain(rule);
  });

  test("runDashboard 写出 ledger.json + ledger.sha256，哈希与字节一致", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const dir = await runDir(root, "glyph-audit-4");
    await writeJson(dir, "glyph.json", { missing: [{ char: "缺" }] });

    const result = await runDashboard(root, "runs", { limit: 10 });
    expect(result.total).toBe(1);
    const ledgerText = await readFile(result.ledgerFile, "utf8");
    expect(sha256(ledgerText)).toBe(result.ledgerSha256);
    expect((await readFile(join(result.directory, "ledger.sha256"), "utf8")).trim()).toBe(result.ledgerSha256);
    const html = await readFile(result.file, "utf8");
    expect(html).toContain("PlayRanger 看板");
    expect(html).toContain("缺陷漏斗");
    expect(html).toContain("glyph-audit-4");

    // 看板产物自身不是被测事实：不回流进账本，但要在 corpus.ignored 里如实计数。
    const again = await buildLedger(root, "runs");
    expect(again.runs.some(record => record.kind === "dashboard")).toBe(false);
    expect(again.corpus.ignored).toBeGreaterThanOrEqual(1);
    expect(again.runs.every(record => record.kind !== "other")).toBe(true);
  });

  test("limit 非法直接拒绝，不静默截断", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await expect(buildLedger(root, "runs", { limit: 0 })).rejects.toThrow("DASHBOARD_LIMIT_INVALID");
    await expect(buildLedger(root, "runs", { limit: 1.5 })).rejects.toThrow("DASHBOARD_LIMIT_INVALID");
    await expect(runDashboard(root, "runs", { limit: 5001 })).rejects.toThrow("DASHBOARD_LIMIT_INVALID");
  });
});

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

async function writeRegistry(root: string, cases: unknown): Promise<void> {
  await mkdir(join(root, ".playraanger-local"), { recursive: true });
  await writeFile(join(root, ".playraanger-local", "repro-registry.json"), JSON.stringify({ version: "1", cases }, null, 2));
}

/** 三个运行：项目 A、项目 B、认不出身份——过滤三态各占一个。 */
async function identityCorpus(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dash-"));
  const a = await runDir(root, "case-1");
  await writeJson(a, "build_info.json", { gameId: "grid-fixture", buildHash: HASH_A, commit: "5549a53", platform: "webgl" });
  const b = await runDir(root, "case-2");
  await writeJson(b, "build_info.json", { gameId: "other-game", buildHash: HASH_B, platform: "windows" });
  const c = await runDir(root, "check-1");
  await writeFile(join(c, "log.txt"), "认不出身份的运行");
  return root;
}

describe("项目/构建身份：分组、过滤三态、缺陷链贯通", () => {
  test("按产物字段分组，认不出身份的运行单独报数、不进分组", async () => {
    const ledger = await buildLedger(await identityCorpus(), "runs");
    expect(ledger.version).toBe("2");
    expect(ledger.builds.map(group => group.projectId)).toEqual(["grid-fixture", "other-game", null]);
    const first = ledger.builds[0]!;
    expect(first.buildHash).toBe(HASH_A);
    expect(first.commit).toBe("5549a53");
    expect(first.platform).toBe("webgl");
    expect(first.runs).toBe(1);
    expect(first.sample).toEqual(["case-1"]);
    // 认不出构建身份的组排最后、如实计数，不并进任何项目也不丢掉。
    const unknownGroup = ledger.builds[2]!;
    expect(unknownGroup.identified).toBe(false);
    expect(unknownGroup.runs).toBe(1);
    expect(unknownGroup.sample).toEqual(["check-1"]);
    expect(unknownGroup.buildHash).toBeNull();
    expect(unknownGroup.platform).toBeNull();
    expect(first.identified).toBe(true);
    expect(ledger.corpus.unidentified).toBe(1);
    expect(ledger.corpus.collected).toBe(3);
    expect(ledger.runs.find(record => record.id === "check-1")?.identity.projectId).toBeNull();
    const html = renderDashboard(ledger);
    expect(html).toContain("构建分组");
    expect(html).toContain("认不出身份");
  });

  test("--project 过滤：命中 1、明确排除 1、认不出身份 1，三者分开报", async () => {
    const root = await identityCorpus();
    const ledger = await buildLedger(root, "runs", { project: "grid-fixture" });
    expect(ledger.runs.map(record => record.id)).toEqual(["case-1"]);
    expect(ledger.corpus.collected).toBe(1);
    expect(ledger.corpus.filteredOut).toBe(1);
    expect(ledger.corpus.unidentified).toBe(1);
    expect(ledger.builds.map(group => group.projectId)).toEqual(["grid-fixture"]);
    const html = renderDashboard(ledger);
    expect(html).toContain("明确排除 1 个");
    expect(html).toContain("grid-fixture");
  });

  test("项目过滤也约束固化注册表，不把旧游戏条目带入工具夹具", async () => {
    const root = await identityCorpus();
    await writeRegistry(root, [
      { id: "repro-aaaaaa", game: "grid-fixture", platform: "webgl", steps: 1, outcome: "PASSED", ruleIds: [], promotedAt: "2026-11-01T00:00:00Z" },
      { id: "repro-bbbbbb", game: "other-game", platform: "webgl", steps: 1, outcome: "PASSED", ruleIds: [], promotedAt: "2026-11-01T00:00:00Z" },
    ]);
    const ledger = await buildLedger(root, "runs", { project: "grid-fixture" });
    expect(ledger.defects.map(chain => chain.projectId)).toEqual(["grid-fixture"]);
    expect(ledger.funnel.metrics.find(metric => metric.label === "已固化")?.value).toBe(1);
    const byBuild = await buildLedger(root, "runs", { project: "grid-fixture", build: HASH_A.slice(0, 8) });
    expect(byBuild.defects).toEqual([]);
    expect(byBuild.funnel.metrics.find(metric => metric.label === "已固化")?.value).toBe(0);
    expect(byBuild.funnel.note).toContain("没有构建哈希");
  });

  test("--build 认 buildHash 前缀也认 commit 前缀", async () => {
    const root = await identityCorpus();
    expect((await buildLedger(root, "runs", { build: HASH_A.slice(0, 8) })).runs.map(record => record.id)).toEqual(["case-1"]);
    expect((await buildLedger(root, "runs", { build: "5549A5" })).runs.map(record => record.id)).toEqual(["case-1"]);
    expect((await buildLedger(root, "runs", { build: "c".repeat(8) })).runs).toEqual([]);
  });

  test("limit 不改变 filteredOut / unidentified：它们是全量事实", async () => {
    const root = await identityCorpus();
    const ledger = await buildLedger(root, "runs", { limit: 1, project: "other-game" });
    expect(ledger.corpus.collected).toBe(1);
    expect(ledger.corpus.filteredOut).toBe(1);
    expect(ledger.corpus.unidentified).toBe(1);
  });

  test("同一 reproId 贯通录制 → 重放 → 最小化 → 固化", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    const l6Dir = await runDir(root, "l6-1");
    const replayDir = await runDir(root, "repro-replay-1");
    const minimizeDir = await runDir(root, "repro-minimize-1");
    await writeJson(l6Dir, "repro.json", {
      id: "repro-bc0195faaa88", target: { game: "l6", platform: "webgl", buildHash: HASH_A },
      expected: { ruleIds: ["l6.sequence_valid", "l6.decoy_trap"] },
    });
    await writeJson(replayDir, "verdict.json", {
      reproId: "repro-bc0195faaa88", state: "same", matched: 6, total: 6,
    });
    await writeJson(minimizeDir, "result.json", {
      verifiedSame: true, sourceId: "repro-bc0195faaa88", minimizedId: "repro-1a2b3c",
    });
    // 账本时间线取自目录 mtime；夹具写得太快会落进同一毫秒，排序退化成 runId 平局裁决。显式钉死。
    for (const [index, dir] of [l6Dir, replayDir, minimizeDir].entries()) {
      const when = new Date(Date.UTC(2026, 10, 9, 0, 0, index));
      await utimes(dir, when, when);
    }
    await writeRegistry(root, [{
      id: "repro-bc0195faaa88", game: "l6", platform: "webgl", steps: 6,
      outcome: "PASSED", ruleIds: ["l6.sequence_valid"], promotedAt: "2026-11-09T00:00:00.000Z",
    }, {
      id: "repro-999999", game: "l6", platform: "webgl", steps: 3,
      outcome: "PASSED", ruleIds: [], promotedAt: "2026-11-09T00:00:00.000Z",
    }]);

    const ledger = await buildLedger(root, "runs");
    const chain = ledger.defects.find(entry => entry.reproId === "repro-bc0195faaa88")!;
    expect(chain.reach).toBe("promoted");
    expect(chain.promoted).toBe(true);
    expect(chain.origin).toBe("runs");
    expect(chain.projectId).toBe("l6");
    expect(chain.ruleIds).toEqual(["l6.sequence_valid", "l6.decoy_trap"]);
    expect(chain.runs.map(run => run.kind)).toEqual(["l6", "repro-replay", "repro-minimize"]);
    expect(chain.minimizedTo).toBe("repro-1a2b3c");
    expect(chain.note).toContain("重放 1 次");

    // 注册表里有、runs/ 里已被清理：身份留着，但如实说明本轮没重跑过。
    const orphan = ledger.defects.find(entry => entry.reproId === "repro-999999")!;
    expect(orphan.origin).toBe("registry");
    expect(orphan.runs).toEqual([]);
    expect(orphan.note).toContain("runs/ 里没有这条记录");
    expect(renderDashboard(ledger)).toContain("缺陷链");
  });

  test("重放 pass 只说明复现成功，reach 不等于「修好了」", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(root, "l6-2"), "repro.json", { id: "repro-aaaaaa", target: { game: "l6" } });
    await writeJson(await runDir(root, "repro-replay-2"), "verdict.json", { reproId: "repro-aaaaaa", state: "same", matched: 3, total: 3 });
    const chain = (await buildLedger(root, "runs")).defects[0]!;
    expect(chain.reach).toBe("replayed");
    expect(chain.promoted).toBe(false);
    expect(chain.note).toContain("pass 1");
  });

  test("固化注册表读不到时 promoted 写未知，不写成 false", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(root, "l6-3"), "repro.json", { id: "repro-bbbbbb", target: { game: "l6" } });
    await writeRegistry(root, "不是数组");
    const chain = (await buildLedger(root, "runs")).defects[0]!;
    expect(chain.promoted).toBeNull();
    expect(chain.reach).toBe("captured");
    expect(chain.note).toContain("固化注册表不可读");
  });
});

describe("基线比较：只有口径一致才给回归/修复结论", () => {
  async function coverageRoot(name: string, overrides: Record<string, unknown>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(root, name), "report.json", coverageReport(overrides));
    return root;
  }

  test("pass → fail 判回归，fail → pass 判修复", async () => {
    const baseline = await buildLedger(await coverageRoot("coverage-1", {}), "runs");
    const regressed = await buildLedger(await coverageRoot("coverage-2", { status: "breached" }), "runs", {
      baseline, baselineSource: "runs/dashboard-1/ledger.json",
    });
    expect(regressed.baseline?.regression).toBe(1);
    expect(regressed.baseline?.fixed).toBe(0);
    const transition = regressed.baseline?.transitions[0]!;
    expect(transition.surface).toBe("grid-fixture/coverage");
    expect(transition.comparable).toBe(true);
    expect(transition.from?.runId).toBe("coverage-1");
    expect(transition.to?.runId).toBe("coverage-2");

    const fixed = await buildLedger(await coverageRoot("coverage-3", {}), "runs", {
      baseline: await buildLedger(await coverageRoot("coverage-4", { status: "breached" }), "runs"),
      baselineSource: "旧账本",
    });
    expect(fixed.baseline?.fixed).toBe(1);
    expect(fixed.baseline?.regression).toBe(0);
  });

  test("有一侧没跑判 not-run，不当作修复也不当作回归", async () => {
    const root = await coverageRoot("coverage-5", {});
    await writeJson(await runDir(root, "asset-truth-1"), "ledger.json", {
      status: "wired", targetId: "grid-fixture", contractSha256: HASH_B,
      summary: { objects: 6, wired: 6, findings: 0, high: 0 },
    });
    const baseline = await buildLedger(root, "runs");

    const currentRoot = await coverageRoot("coverage-6", {});
    const current = await buildLedger(currentRoot, "runs", { baseline, baselineSource: "runs/dashboard-1/ledger.json" });
    const notRun = current.baseline?.transitions.find(item => item.kind === "asset-truth")!;
    expect(notRun.transition).toBe("not-run");
    expect(notRun.comparable).toBe(false);
    expect(notRun.reason).toContain("本次语料里没有");
    expect(current.baseline?.regression).toBe(0);
    expect(current.baseline?.fixed).toBe(0);
    expect(current.baseline?.unchanged).toBe(1);
  });

  test("有一侧判不出状态 → unverifiable，不给结论", async () => {
    const baseline = await buildLedger(await coverageRoot("coverage-7", { status: "unverified" }), "runs");
    const current = await buildLedger(await coverageRoot("coverage-8", {}), "runs", { baseline, baselineSource: "旧账本" });
    expect(current.baseline?.unverifiable).toBe(1);
    expect(current.baseline?.comparable).toBe(0);
    expect(current.baseline?.transitions[0]?.reason).toContain("判不出状态");
  });

  test("分母（scopeSha256）变了 → incomparable，不报修复", async () => {
    const baseline = await buildLedger(await coverageRoot("coverage-9", { status: "breached" }), "runs");
    const current = await buildLedger(await coverageRoot("coverage-10", { scopeSha256: HASH_B }), "runs", {
      baseline, baselineSource: "旧账本",
    });
    expect(current.baseline?.incomparable).toBe(1);
    expect(current.baseline?.fixed).toBe(0);
    expect(current.baseline?.transitions[0]?.reason).toContain("分母不是同一套");
  });

  test("构建变了仍然比较，只标 buildChanged；两侧都没有构建身份则标未知", async () => {
    const baseline = await buildLedger(
      await coverageRoot("coverage-11", { buildInfo: { gameId: "grid-fixture", buildHash: HASH_A } }), "runs");
    const current = await buildLedger(
      await coverageRoot("coverage-12", { buildInfo: { gameId: "grid-fixture", buildHash: HASH_B } }),
      "runs", { baseline, baselineSource: "旧账本" },
    );
    expect(current.baseline?.unchanged).toBe(1);
    expect(current.baseline?.transitions[0]?.buildChanged).toBe(true);
    expect(current.baseline?.transitions[0]?.comparable).toBe(true);

    // coverageReport 本身不带构建身份：这时写「未知」，不猜成 false。
    const noBuild = await buildLedger(await coverageRoot("coverage-19", {}), "runs", {
      baseline: await buildLedger(await coverageRoot("coverage-20", {}), "runs"),
      baselineSource: "旧账本",
    });
    expect(noBuild.baseline?.transitions[0]?.buildChanged).toBeNull();
  });

  test("过滤条件同时作用在基线一侧：别的项目不参与比较", async () => {
    const baseRoot = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(baseRoot, "coverage-13"), "report.json", coverageReport());
    await writeJson(await runDir(baseRoot, "coverage-14"), "report.json", coverageReport({ targetId: "other-game" }));
    const baseline = await buildLedger(baseRoot, "runs");

    const currentRoot = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(currentRoot, "coverage-15"), "report.json", coverageReport({ status: "breached" }));
    await writeJson(await runDir(currentRoot, "coverage-16"), "report.json", coverageReport({ targetId: "other-game" }));
    const current = await buildLedger(currentRoot, "runs", {
      project: "grid-fixture", baseline, baselineSource: "旧账本",
    });
    expect(current.baseline?.transitions.map(item => item.surface)).toEqual(["grid-fixture/coverage"]);
    expect(current.baseline?.regression).toBe(1);
  });

  test("repro-replay / repro-minimize 不参与比较：复现成功不等于修好", async () => {
    const baseRoot = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(baseRoot, "l6-4"), "repro.json", { id: "repro-cccccc", target: { game: "l6" } });
    await writeJson(await runDir(baseRoot, "repro-replay-3"), "verdict.json", { reproId: "repro-cccccc", state: "same", matched: 3, total: 3 });
    const baseline = await buildLedger(baseRoot, "runs");

    // 重放从 same 变成 different（pass → fail），但基线里不许出现「回归」这一格：
    // 重放判 fail 说明复现不出来了，不是游戏坏了。
    const currentRoot = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(currentRoot, "l6-5"), "repro.json", { id: "repro-cccccc", target: { game: "l6" } });
    await writeJson(await runDir(currentRoot, "repro-replay-4"), "verdict.json", { reproId: "repro-cccccc", state: "different", matched: 0, total: 3 });
    const current = await buildLedger(currentRoot, "runs", { baseline, baselineSource: "旧账本" });
    expect(current.baseline?.transitions.map(item => item.kind)).toEqual(["l6"]);
    expect(current.baseline?.regression).toBe(0);
    expect(current.baseline?.fixed).toBe(0);
    // l6 只有 repro.json、判不出健康状态 → unverifiable，不硬给结论。
    expect(current.baseline?.unverifiable).toBe(1);
  });
});

describe("账本 v2 往返：能当基线读回来，旧口径拒绝", () => {
  test("runDashboard 写出的 ledger.json 可以原样读回", async () => {
    const root = await identityCorpus();
    const result = await runDashboard(root, "runs", { limit: 10, project: "grid-fixture" });
    expect(result.filters).toEqual({ project: "grid-fixture", build: null });
    expect(result.filteredOut).toBe(1);
    expect(result.unidentified).toBe(1);
    expect(result.builds.map(group => group.projectId)).toEqual(["grid-fixture"]);
    expect(result.baseline).toBeNull();

    const again = await readLedgerFile(result.ledgerFile);
    expect(again.version).toBe("2");
    expect(again.runs.map(record => record.id)).toEqual(["case-1"]);
    expect(again.runs[0]?.identity.projectId).toBe("grid-fixture");
  });

  test("--baseline 接受看板目录，比出回归就写进结果与 HTML", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeJson(await runDir(root, "coverage-17"), "report.json", coverageReport());
    const first = await runDashboard(root, "runs", { limit: 10 });

    await writeJson(await runDir(root, "coverage-18"), "report.json", coverageReport({ status: "breached" }));
    const second = await runDashboard(root, "runs", { limit: 10, baseline: first.directory });
    expect(second.baseline?.source).toBe(join(first.directory, "ledger.json"));
    expect(second.baseline?.regression).toBe(1);
    const html = await readFile(second.file, "utf8");
    expect(html).toContain("基线对比");
    expect(html).toContain("回归");
    expect(html).toContain("grid-fixture/coverage");
  });

  test("旧口径（version 1）与非法账本都拒绝，不硬比", async () => {
    const root = await mkdtemp(join(tmpdir(), "dash-"));
    await writeFile(join(root, "old.json"), JSON.stringify({ version: "1", tool: "PlayRaanger", runs: [] }));
    await expect(readLedgerFile(join(root, "old.json"))).rejects.toThrow("DASHBOARD_BASELINE_OUTDATED");
    await writeFile(join(root, "bad.json"), JSON.stringify({ hello: "world" }));
    await expect(readLedgerFile(join(root, "bad.json"))).rejects.toThrow("DASHBOARD_BASELINE_INVALID");
    await expect(runDashboard(root, "runs", { baseline: join(root, "old.json") })).rejects.toThrow("DASHBOARD_BASELINE_OUTDATED");
  });
});
