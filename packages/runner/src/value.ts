import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DASHBOARD_RULES, buildLedger, readLedgerFile,
  type BaselineComparison, type Card, type CardStatus, type DashboardLedger,
} from "./dashboard.ts";
import { runsRoot } from "./paths.ts";

/** 证据充分程度：verified = 输入全读到了；partial = 有缺口但部分可读；unverified = 没有输入，不下结论。 */
export type ValueConfidence = "verified" | "partial" | "unverified";

export interface ValueCostSample {
  runId: string;
  file: string;
  /** result.json 的 status；读不到或不合法时为 null。 */
  status: string | null;
  modelCalls: number | null;
  sha256: string | null;
}

export interface ValueRepairSample {
  runId: string;
  file: string;
  reproId: string | null;
  provenance: string | null;
  sha256: string | null;
}

export interface ValueReport {
  version: "1";
  tool: "PlayRaanger";
  generatedAt: string;
  rules: readonly string[];
  corpus: DashboardLedger["corpus"];
  filters: { project: string | null; build: string | null };
  funnel: {
    confidence: ValueConfidence;
    /** 直接复用看板漏斗卡（含公式与样本），不另算一套。 */
    card: Card;
    chains: number;
    reach: Record<"captured" | "replayed" | "minimized" | "promoted", number>;
    note: string | null;
  };
  coverage: {
    confidence: ValueConfidence;
    /** 直接复用看板覆盖率卡（含 pedigree），不另算一套。 */
    card: Card;
  };
  regression: {
    confidence: ValueConfidence;
    baseline: BaselineComparison | null;
    promotedChains: number;
    promotedUnknown: number;
    replay: { pass: number; fail: number; unknown: number };
    note: string | null;
  };
  cost: {
    confidence: ValueConfidence;
    scope: string;
    cases: number;
    casesReadable: number;
    casesUnreadable: string[];
    confirmedDefects: number | null;
    totalModelCalls: number | null;
    callsPerConfirmedDefect: number | null;
    /** 永远是 null：没有价格表就不编金额。 */
    money: null;
    repairs: {
      total: number;
      readable: number;
      withReproId: number;
      withoutReproId: number;
      modelRecipe: number;
      deterministicRecipe: number;
      unreadable: string[];
    };
    samples: ValueCostSample[];
    repairSamples: ValueRepairSample[];
    note: string | null;
  };
  notes: string[];
}

const EPISODE_STATUSES = new Set([
  "DEFECT_CONFIRMED", "GAME_TERMINATED", "BUDGET_TRUNCATED", "ENVIRONMENT_FAILURE",
]);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : null;

async function readJsonWithSha(file: string): Promise<{ data: Record<string, unknown> | null; sha256: string | null }> {
  try {
    const buffer = await readFile(file);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    let data: Record<string, unknown> | null = null;
    try {
      data = asRecord(JSON.parse(buffer.toString("utf8")));
    } catch {
      data = null;
    }
    return { data, sha256 };
  } catch {
    return { data: null, sha256: null };
  }
}

function coverageConfidence(card: Card): ValueConfidence {
  if (card.status === "empty") return "unverified";
  if (card.status === "unknown" || card.status === "blocked") return "partial";
  return "verified";
}

/** L1：从现有 runs/ 账本拼价值口径。只读证据，不新增事实、不重跑测试。 */
export async function buildValue(
  root: string, runsDir?: string,
  options: { limit?: number; now?: string; project?: string; build?: string; baseline?: DashboardLedger | null; baselineSource?: string } = {},
): Promise<ValueReport> {
  const ledger = await buildLedger(root, runsDir, options);
  const base = runsRoot(root, runsDir);

  const promotedMetric = ledger.funnel.metrics.find(metric => metric.label === "已固化");
  const promotedValue = promotedMetric?.value ?? null;
  const reach: ValueReport["funnel"]["reach"] = { captured: 0, replayed: 0, minimized: 0, promoted: 0 };
  for (const chain of ledger.defects) reach[chain.reach] += 1;
  const funnelConfidence: ValueConfidence = ledger.corpus.collected === 0 ? "unverified"
    : typeof promotedValue === "number" ? "verified" : "partial";

  const coverageCard = ledger.cards.find(card => card.id === "coverage")!;

  const replayRuns = ledger.runs.filter(record => record.kind === "repro-replay");
  const replay = {
    pass: replayRuns.filter(record => record.status === "pass").length,
    fail: replayRuns.filter(record => record.status === "fail").length,
    unknown: replayRuns.filter(record => record.status === "unknown").length,
  };
  const baseline = ledger.baseline;
  const regressionConfidence: ValueConfidence = baseline === null ? "unverified"
    : baseline.unverifiable + baseline.incomparable + baseline.notRun > 0 ? "partial" : "verified";

  const caseRuns = ledger.runs.filter(record => record.kind === "case");
  const samples: ValueCostSample[] = [];
  const casesUnreadable: string[] = [];
  let casesReadable = 0;
  let confirmed = 0;
  let totalCalls = 0;
  let callsMissing = 0;
  for (const run of caseRuns) {
    const { data, sha256 } = await readJsonWithSha(join(base, run.id, "result.json"));
    const rawStatus = typeof data?.status === "string" ? data.status : null;
    const status = rawStatus !== null && EPISODE_STATUSES.has(rawStatus) ? rawStatus : null;
    const rawCalls = data?.modelCalls;
    const modelCalls = typeof rawCalls === "number" && Number.isInteger(rawCalls) && rawCalls >= 0 ? rawCalls : null;
    samples.push({ runId: run.id, file: "result.json", status, modelCalls, sha256 });
    if (data === null || status === null) {
      casesUnreadable.push(run.id);
      continue;
    }
    casesReadable += 1;
    if (status === "DEFECT_CONFIRMED") confirmed += 1;
    if (modelCalls === null) callsMissing += 1;
    else totalCalls += modelCalls;
  }
  const statusComplete = casesUnreadable.length === 0;
  const callsComplete = statusComplete && callsMissing === 0;
  const confirmedDefects = casesReadable === 0 || !statusComplete ? null : confirmed;
  const totalModelCalls = casesReadable === 0 || !callsComplete ? null : totalCalls;
  const callsPerConfirmedDefect = totalModelCalls !== null && confirmedDefects !== null && confirmedDefects > 0
    ? Math.round((totalModelCalls / confirmedDefects) * 100) / 100
    : null;
  const costConfidence: ValueConfidence = caseRuns.length === 0 ? "unverified"
    : casesUnreadable.length > 0 || callsMissing > 0 ? "partial" : "verified";

  const repairRuns = ledger.runs.filter(record => record.kind === "repair");
  const repairSamples: ValueRepairSample[] = [];
  const repairUnreadable: string[] = [];
  let repairReadable = 0;
  let withReproId = 0;
  let modelRecipe = 0;
  let deterministicRecipe = 0;
  for (const run of repairRuns) {
    const { data, sha256 } = await readJsonWithSha(join(base, run.id, "verification.json"));
    const reproId = typeof data?.reproId === "string" && data.reproId !== "" ? data.reproId : null;
    const provenance = typeof data?.provenance === "string" ? data.provenance : null;
    repairSamples.push({ runId: run.id, file: "verification.json", reproId, provenance, sha256 });
    if (data === null) {
      repairUnreadable.push(run.id);
      continue;
    }
    repairReadable += 1;
    if (reproId !== null) withReproId += 1;
    if (provenance === "model-selected-recipe") modelRecipe += 1;
    else if (provenance === "deterministic-recipe (not AI)") deterministicRecipe += 1;
  }

  const costNotes = [
    casesUnreadable.length > 0 ? `result.json 读不到或 status 不合法：${casesUnreadable.length} 个（${casesUnreadable.slice(0, 5).join("、")}${casesUnreadable.length > 5 ? "…" : ""}）：确认缺陷数与调用总数记未提供，不给残缺合计。` : null,
    callsMissing > 0 ? `${callsMissing} 个 case 缺 modelCalls 字段：调用总数记未提供，不给残缺合计。` : null,
    confirmedDefects === 0 ? "没有 DEFECT_CONFIRMED 的 case：每缺陷调用次数无意义，记未提供。" : null,
    repairUnreadable.length > 0 ? `verification.json 读不到：${repairUnreadable.length} 个 repair 运行。` : null,
  ].filter((value): value is string => value !== null);

  return {
    version: "1",
    tool: "PlayRaanger",
    generatedAt: options.now ?? new Date().toISOString(),
    rules: DASHBOARD_RULES,
    corpus: ledger.corpus,
    filters: ledger.filters,
    funnel: {
      confidence: funnelConfidence,
      card: ledger.funnel,
      chains: ledger.defects.length,
      reach,
      note: funnelConfidence === "unverified" ? "语料为空：漏斗各层记未提供，不写 0。"
        : funnelConfidence === "partial" ? "固化注册表读不到：固化数记未提供（见漏斗卡 note）。" : null,
    },
    coverage: { confidence: coverageConfidence(coverageCard), card: coverageCard },
    regression: {
      confidence: regressionConfidence,
      baseline,
      promotedChains: ledger.defects.filter(chain => chain.promoted === true).length,
      promotedUnknown: ledger.defects.filter(chain => chain.promoted === null).length,
      replay,
      note: baseline === null
        ? "未提供基线：不给回归/修复结论。重放计数与固化链数是事实陈述，不是「拦截了多少回归」。"
        : null,
    },
    cost: {
      confidence: costConfidence,
      scope: "只数 case-* 运行 result.json 的 modelCalls 与 status；campaign 回合与 l6 不计入。baseline 探索（modelCalls=0）计入运行数但不贡献调用。金额永远未提供：本机没有价格表，不编单价。",
      cases: caseRuns.length,
      casesReadable,
      casesUnreadable,
      confirmedDefects,
      totalModelCalls,
      callsPerConfirmedDefect,
      money: null,
      repairs: {
        total: repairRuns.length,
        readable: repairReadable,
        withReproId,
        withoutReproId: repairReadable - withReproId,
        modelRecipe,
        deterministicRecipe,
        unreadable: repairUnreadable,
      },
      samples,
      repairSamples,
      note: costNotes.length > 0 ? costNotes.join(" ") : null,
    },
    notes: [
      "L0→L1：本报告只从 runs/ 既有产物拼出，不新增事实、不重跑任何测试；重跑 value 按当前 runs/ 重算。",
      "漏斗与覆盖直接复用看板账本的卡片（同一公式、同一 sha256 pedigree），不另算一套口径。",
      "缺数据一律 null（未提供），不写 0——0 是结论，「没跑」不是。",
      "每缺陷调用次数是 ROI 原料，不是钱；没有价格表就不给金额。",
      `语料：扫描 ${ledger.corpus.scanned} 个目录，收集 ${ledger.corpus.collected} 个（limit=${ledger.corpus.limit}）；明确排除 ${ledger.corpus.filteredOut} 个，认不出身份 ${ledger.corpus.unidentified} 个。`,
      "本报告是汇总不是门禁：退出码恒 0；要判红用 dashboard --baseline / review / check。",
    ],
  };
}

export interface ValueResult {
  directory: string;
  file: string;
  sha256: string;
  corpus: { collected: number; filteredOut: number; unidentified: number };
  filters: { project: string | null; build: string | null };
  funnel: { confidence: ValueConfidence; conclusion: string; chains: number };
  coverage: { confidence: ValueConfidence; status: CardStatus; conclusion: string };
  regression: {
    confidence: ValueConfidence;
    baseline: { source: string; regression: number; fixed: number; unchanged: number } | null;
    promotedChains: number;
    replay: { pass: number; fail: number; unknown: number };
  };
  cost: {
    confidence: ValueConfidence;
    cases: number;
    confirmedDefects: number | null;
    totalModelCalls: number | null;
    callsPerConfirmedDefect: number | null;
    money: null;
    repairs: { total: number; withReproId: number; modelRecipe: number };
  };
}

/** 写出两件套：value.json（L1）+ value.sha256。与看板一样只写自己的产物目录，不碰历史 runs。 */
export async function runValue(
  root: string, runsDir?: string,
  options: { limit?: number; now?: string; project?: string; build?: string; baseline?: string } = {},
): Promise<ValueResult> {
  let baseline: DashboardLedger | null = null;
  let baselineSource: string | undefined;
  if (options.baseline !== undefined && options.baseline.trim() !== "") {
    const candidate = options.baseline.endsWith(".json") ? options.baseline : join(options.baseline, "ledger.json");
    baseline = await readLedgerFile(candidate);
    baselineSource = candidate;
  }
  const report = await buildValue(root, runsDir, {
    limit: options.limit, now: options.now, project: options.project, build: options.build,
    baseline, baselineSource,
  });
  const directory = join(runsRoot(root, runsDir), `value-${Date.now()}`);
  const file = join(directory, "value.json");
  const text = JSON.stringify(report, null, 2);
  const sha256 = createHash("sha256").update(text).digest("hex");
  await mkdir(directory, { recursive: true });
  await writeFile(file, text);
  await writeFile(join(directory, "value.sha256"), `${sha256}\n`);
  return {
    directory, file, sha256,
    corpus: {
      collected: report.corpus.collected,
      filteredOut: report.corpus.filteredOut,
      unidentified: report.corpus.unidentified,
    },
    filters: report.filters,
    funnel: { confidence: report.funnel.confidence, conclusion: report.funnel.card.conclusion, chains: report.funnel.chains },
    coverage: { confidence: report.coverage.confidence, status: report.coverage.card.status, conclusion: report.coverage.card.conclusion },
    regression: {
      confidence: report.regression.confidence,
      baseline: report.regression.baseline === null ? null : {
        source: report.regression.baseline.source,
        regression: report.regression.baseline.regression,
        fixed: report.regression.baseline.fixed,
        unchanged: report.regression.baseline.unchanged,
      },
      promotedChains: report.regression.promotedChains,
      replay: report.regression.replay,
    },
    cost: {
      confidence: report.cost.confidence,
      cases: report.cost.cases,
      confirmedDefects: report.cost.confirmedDefects,
      totalModelCalls: report.cost.totalModelCalls,
      callsPerConfirmedDefect: report.cost.callsPerConfirmedDefect,
      money: null,
      repairs: {
        total: report.cost.repairs.total,
        withReproId: report.cost.repairs.withReproId,
        modelRecipe: report.cost.repairs.modelRecipe,
      },
    },
  };
}