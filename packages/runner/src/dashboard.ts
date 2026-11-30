import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DEFAULT_RUNS_DIR, runsRoot } from "./paths.ts";
import { listPromoted } from "./promote.ts";
import {
  emptyIdentity,
  identityLabel,
  isIdentified,
  matchFilters,
  readIdentity,
  type RunFilters,
  type RunIdentity,
} from "./identity.ts";

/**
 * 静态看板（2026-11-10 重构为 L0 → L1 → L2）。
 *
 * 三层纪律：
 * - L0 证据层：`runs/<id>/` 的落盘产物，只由执行器写，看板只读并计算 sha256；
 * - L1 账本层：`ledger.json`，由 L0 计算得出，可随时重算（本文件 buildLedger）；
 * - L2 视图层：`index.html`，只渲染 L1，不读 L0、不自己算指标。
 *
 * 反幻觉五条写在 DASHBOARD_RULES 里，并在 HTML 页脚原样展示。
 * 关键取舍：**没有数据写「未提供」，不写 0；不可比不画趋势；聚合给公式 + 样本。**
 */

export type RunStatus = "pass" | "fail" | "unknown" | "info";

export interface EvidenceFile {
  name: string;
  bytes: number;
  sha256: string | null;
}

export interface RunRecord {
  id: string;
  kind: string;
  at: string;
  status: RunStatus;
  summary: string;
  /** 状态从哪个文件/字段判出来的；判不出时为 null。 */
  statusSource: string | null;
  /** 这个运行属于哪个项目/构建/缺陷链；读不到就是 null，不拿目录名顶替。 */
  identity: RunIdentity;
  evidence: EvidenceFile[];
}

export interface Pedigree {
  runId: string;
  file: string;
  /** JSON 字段路径，例如 `space.percent`。 */
  field: string;
  sha256: string | null;
}

export interface Metric {
  label: string;
  value: number | string | null;
  unit: string | null;
  detail: string | null;
  pedigree: Pedigree | null;
}

export type CardStatus = "ok" | "attention" | "blocked" | "unknown" | "empty";

export interface Card {
  id: string;
  title: string;
  status: CardStatus;
  conclusion: string;
  metrics: Metric[];
  /** 聚合口径：怎么算的。单值卡片可为 null。 */
  formula: string | null;
  /** 参与聚合的 run id（可复算的样本集合）。 */
  sample: string[];
  note: string | null;
}

export interface TrendPoint {
  runId: string;
  at: string;
  value: number | null;
  note: string | null;
  sha256: string | null;
}

export interface Trend {
  id: string;
  label: string;
  metric: string;
  unit: string;
  comparable: boolean;
  reason: string | null;
  points: TrendPoint[];
  min: number | null;
  max: number | null;
  formula: string;
}

export interface Annotation {
  runId: string;
  file: string;
  field: string;
  text: string;
  sha256: string | null;
}

export interface IntegrityEntry {
  runId: string;
  file: string;
  checked: boolean;
  ok: boolean;
  expected: string | null;
  actual: string | null;
}

/** 同一「项目 × 构建 × 平台 × 规则版本」的运行归到一组；认不出身份的归到 projectId=null 组。 */
export interface BuildGroup {
  /** false = 这一组是「认不出身份」的运行；它们不并进任何项目，单独成组排在最后。 */
  identified: boolean;
  projectId: string | null;
  buildHash: string | null;
  commit: string | null;
  platform: string | null;
  ruleVersion: string | null;
  runs: number;
  pass: number;
  fail: number;
  unknown: number;
  info: number;
  latestAt: string | null;
  sample: string[];
}

/** 缺陷链：同一个 reproId 在录制 → 重放 → 最小化 → 固化之间贯通到哪一步。 */
export interface DefectChain {
  reproId: string;
  projectId: string | null;
  platform: string | null;
  ruleIds: string[];
  /** 链上的运行，按时间正序。 */
  runs: { runId: string; kind: string; status: RunStatus; at: string }[];
  minimizedTo: string | null;
  /** 注册表读不到时为 null（未知），不写成 false。 */
  promoted: boolean | null;
  /** 已经走到的最远一步；只描述证据链，不描述「缺陷是否修好」。 */
  reach: "captured" | "replayed" | "minimized" | "promoted";
  /** 注册表里有、runs/ 里已被清理的情况：origin=registry，runs 为空。 */
  origin: "runs" | "registry";
  note: string;
}

export interface SurfaceVerdict {
  runId: string;
  status: RunStatus;
  at: string;
  buildHash: string | null;
  commit: string | null;
  platform: string | null;
  ruleVersion: string | null;
  contractSha256: string | null;
  scopeSha256: string | null;
}

export type Transition =
  | "regression"
  | "fixed"
  | "unchanged"
  | "not-run"
  | "unverifiable"
  | "incomparable";

export interface SurfaceTransition {
  /** `项目/检查面`，例如 `grid-fixture/asset-truth`。 */
  surface: string;
  projectId: string;
  kind: string;
  from: SurfaceVerdict | null;
  to: SurfaceVerdict | null;
  transition: Transition;
  comparable: boolean;
  /** 不可比 / 判不出的原因；有结论时为 null。 */
  reason: string | null;
  buildChanged: boolean | null;
  ruleVersionChanged: boolean | null;
}

export interface BaselineComparison {
  /** 基线账本路径与生成时间。 */
  source: string;
  generatedAt: string | null;
  /** 两侧都出现、且判定口径可比的检查面数量。 */
  comparable: number;
  incomparable: number;
  regression: number;
  fixed: number;
  unchanged: number;
  notRun: number;
  unverifiable: number;
  transitions: SurfaceTransition[];
  notes: string[];
}

export interface DashboardLedger {
  version: "2";
  tool: "PlayRaanger";
  generatedAt: string;
  rules: readonly string[];
  corpus: {
    runsDir: string;
    scanned: number;
    ignored: number;
    /** 被 --project / --build 明确排除的运行数（身份认出来但不是要找的）。 */
    filteredOut: number;
    /** 认不出身份、因而无法判断是否属于过滤条件的运行数——不计入 collected。 */
    unidentified: number;
    collected: number;
    limit: number;
    sample: string[];
  };
  filters: { project: string | null; build: string | null };
  /** 没有任何可收集的运行时为 null——「0 个」是结论，「没扫到」不是。 */
  counts: Record<RunStatus, number> | null;
  byKind: { kind: string; total: number; fail: number; unknown: number }[];
  builds: BuildGroup[];
  defects: DefectChain[];
  cards: Card[];
  funnel: Card;
  trends: Trend[];
  annotations: Annotation[];
  integrity: { checked: number; failed: number; entries: IntegrityEntry[] };
  baseline: BaselineComparison | null;
  runs: RunRecord[];
  notes: string[];
}

export const DASHBOARD_RULES = [
  "每个数字都带 pedigree：单点给 runId + 文件 + 字段路径 + sha256；聚合给公式 + 样本集，样本里的每个 run 在明细表都有证据哈希。",
  "没有数据的格子写「未提供」，不写 0——0 是一个结论，「没跑」不是。",
  "不可比时不画趋势：样本不足或口径不一致时只列原始点，并写明原因。",
  "聚合必须可复算：给公式 + 样本集合，不提供「我们算好了」。",
  "模型文字不进图表：只作附注，并标注「模型观点，非证据」。",
] as const;

export const MODEL_VIEW_DISCLAIMER = "模型观点，非证据";

const KINDS: [RegExp, string][] = [
  [/^l6-/, "l6"],
  [/^repro-replay-/, "repro-replay"],
  [/^repro-minimize-/, "repro-minimize"],
  [/^repro-/, "repro"],
  [/^case-/, "case"],
  [/^repair-/, "repair"],
  [/^check-/, "check"],
  [/^freeze-/, "freeze"],
  [/^journal-/, "journal"],
  [/^tuning-/, "tuning"],
  [/^determinism-/, "determinism"],
  [/^asset-truth-/, "asset-truth"],
  [/^asset-closure-/, "asset-closure"],
  [/^preflight-rules-/, "preflight-rules"],
  [/^preflight-budget-/, "preflight-budget"],
  [/^preflight-diff-/, "preflight-diff"],
  [/^preflight-suite-/, "preflight-suite"],
  [/^dossier-/, "dossier"],
  [/^ingest-/, "ingest"],
  [/^derive-/, "derive"],
  [/^matrix-/, "matrix"],
  [/^structure-/, "structure"],
  [/^perf-gate-/, "perf-gate"],
  [/^glyph-audit-/, "glyph-audit"],
  [/^contrast-audit-/, "contrast-audit"],
  [/^pseudo-audit-/, "pseudo-audit"],
  [/^patrol-/, "patrol"],
  [/^watch-/, "watch"],
  [/^impact-/, "impact"],
  [/^coverage-/, "coverage"],
  [/^visual-/, "visual"],
  [/^sglang-eval-/, "sglang-eval"],
  [/^dashboard-/, "dashboard"],
  [/^value-/, "value"],
  [/^reflect-/, "reflect"],
];

export function classifyRun(id: string): string {
  for (const [pattern, kind] of KINDS) if (pattern.test(id)) return kind;
  return "other";
}

const INFO_KINDS = new Set([
  "ingest", "derive", "dossier", "case", "repro", "repair", "tuning", "watch",
  "visual", "sglang-eval", "dashboard", "journal", "value",
]);

interface Artifact {
  data: unknown;
  sha256: string;
  bytes: number;
}

interface ReaderEntry {
  runId: string;
  dir: string;
  file: string;
  sha256: string;
}

interface Reader {
  get(runId: string, dir: string, file: string): Promise<Artifact | null>;
  used(): ReaderEntry[];
}

/** 读 JSON 产物并同时算 sha256；同一文件只读一次（状态判定与卡片共用）。 */
function makeReader(): Reader {
  const cache = new Map<string, Promise<Artifact | null>>();
  const entries = new Map<string, ReaderEntry>();
  return {
    get(runId, dir, file) {
      const key = `${dir}\u0000${file}`;
      let pending = cache.get(key);
      if (!pending) {
        pending = (async () => {
          try {
            const buffer = await readFile(join(dir, file));
            const sha256 = createHash("sha256").update(buffer).digest("hex");
            entries.set(`${runId}/${file}`, { runId, dir, file, sha256 });
            return { data: JSON.parse(buffer.toString("utf8")), sha256, bytes: buffer.length };
          } catch {
            return null;
          }
        })();
        cache.set(key, pending);
      }
      return pending;
    },
    used: () => [...entries.values()],
  };
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : null;

const numOf = (record: Record<string, unknown> | null, key: string): number | null =>
  typeof record?.[key] === "number" ? record[key] as number : null;

const strOf = (record: Record<string, unknown> | null | undefined, key: string): string | null =>
  typeof record?.[key] === "string" ? record[key] as string : null;

const countOf = (value: unknown): number | null => Array.isArray(value) ? value.length : null;

function reasonsOf(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const labels = new Set<string>();
  for (const item of value) {
    const record = asRecord(item);
    const label = strOf(record, "reason") ?? strOf(record, "kind") ?? strOf(record, "code");
    if (label) labels.add(label);
  }
  return [...labels].join(" / ");
}

interface Summarized {
  status: RunStatus;
  summary: string;
  source: string | null;
}

async function summarizeRun(kind: string, dir: string, runId: string, reader: Reader): Promise<Summarized> {
  if (INFO_KINDS.has(kind)) return { status: "info", summary: kind, source: null };

  if (kind === "check") {
    const artifact = await reader.get(runId, dir, "meta.json");
    const data = asRecord(artifact?.data);
    const ok = typeof data?.ok === "boolean" ? data.ok as boolean : null;
    if (ok === null) return { status: "unknown", summary: "缺 meta.json", source: null };
    return { status: ok ? "pass" : "fail", summary: `${kind} 汇总`, source: "meta.json ok" };
  }
  if (kind === "freeze") {
    const artifact = await reader.get(runId, dir, "manifest.json");
    const data = asRecord(artifact?.data);
    const ok = typeof data?.ok === "boolean" ? data.ok as boolean : null;
    if (ok === null) return { status: "unknown", summary: "缺 manifest.json ok", source: null };
    const version = strOf(data, "version") ?? "?";
    const gitRev = strOf(data, "gitRev") ?? "未提交";
    return { status: ok ? "pass" : "fail", summary: `${version} · ${gitRev}`, source: "manifest.json ok" };
  }
  if (kind === "l6") {
    const artifact = await reader.get(runId, dir, "artifact.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 artifact.json", source: null };
    const ok = data.success === true && data.trap === true;
    const perf = asRecord(data.perf)?.atEnd as Record<string, unknown> | undefined;
    const p95 = typeof perf?.p95Ms === "number" ? ` · p95 ${perf.p95Ms}ms` : "";
    return {
      status: ok ? "pass" : "fail",
      summary: `success=${String(data.success)} trap=${String(data.trap)}${p95}`,
      source: "artifact.json success + trap",
    };
  }
  if (kind === "repro-replay") {
    const artifact = await reader.get(runId, dir, "verdict.json");
    const data = asRecord(artifact?.data);
    const state = strOf(data, "state");
    if (state === null) return { status: "unknown", summary: "缺 verdict.json", source: null };
    const matched = typeof data?.matched === "number" ? `${data.matched}/${data.total}` : "";
    return {
      status: state === "same" ? "pass" : "fail",
      summary: `${state}${matched ? ` · ${matched}` : ""}`,
      source: "verdict.json state",
    };
  }
  if (kind === "repro-minimize") {
    const artifact = await reader.get(runId, dir, "result.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 result.json", source: null };
    const verified = data.verifiedSame === true;
    const from = typeof data.originalLength === "number" ? data.originalLength : "未提供";
    const to = typeof data.minimizedLength === "number" ? data.minimizedLength : "未提供";
    return {
      status: verified ? "pass" : "fail",
      summary: `${from} → ${to} 步 · verifiedSame=${String(data.verifiedSame)}`,
      source: "result.json verifiedSame",
    };
  }
  if (kind === "matrix") {
    const artifact = await reader.get(runId, dir, "matrix.json");
    const verdict = asRecord(asRecord(artifact?.data)?.verdict);
    if (!verdict) return { status: "unknown", summary: "缺 matrix.json", source: null };
    const blocking = verdict.blocking === true;
    const platforms = Array.isArray(verdict.platforms) ? verdict.platforms.length : 0;
    return {
      status: blocking ? "fail" : "pass",
      summary: `${platforms} 平台 · ${String(verdict.reason ?? "")}`.slice(0, 120),
      source: "matrix.json verdict.blocking",
    };
  }
  if (kind === "structure") {
    const artifact = await reader.get(runId, dir, "structure.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 structure.json", source: null };
    return {
      status: data.blocking === true ? "fail" : "pass",
      summary: `${countOf(data.findings) ?? 0} 条结构判定`,
      source: "structure.json blocking + findings",
    };
  }
  if (kind === "perf-gate") {
    const artifact = await reader.get(runId, dir, "perf.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 perf.json", source: null };
    const p95 = numOf(asRecord(data.stats), "p95Ms");
    return {
      status: data.blocking === true ? "fail" : "pass",
      summary: p95 === null ? "无帧数据" : `p95 ${p95}ms`,
      source: "perf.json blocking + stats.p95Ms",
    };
  }
  if (kind === "preflight-suite") {
    const artifact = await reader.get(runId, dir, "suite.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 suite.json", source: null };
    const stages = Array.isArray(data.stages) ? data.stages as Record<string, unknown>[] : [];
    const ran = stages.filter(stage => stage.ran === true).length;
    return {
      status: data.blocking === true ? "fail" : "pass",
      summary: `${ran} 阶段执行 · ${String(data.elapsedMs ?? "未提供")}ms`,
      source: "suite.json blocking + stages",
    };
  }
  if (kind === "preflight-diff") {
    const artifact = await reader.get(runId, dir, "diff.json");
    const data = asRecord(artifact?.data);
    const introduced = countOf(data?.introduced);
    if (!data || introduced === null) return { status: "unknown", summary: "缺 diff.json", source: null };
    const comparable = data.comparable === true;
    return {
      status: comparable && introduced === 0 ? "pass" : "fail",
      summary: `新增 ${introduced} · 可比 ${String(comparable)}`,
      source: "diff.json comparable + introduced",
    };
  }
  if (kind === "preflight-rules") {
    const artifact = await reader.get(runId, dir, "report.json");
    const data = asRecord(artifact?.data);
    const ok = typeof data?.ok === "boolean" ? data.ok as boolean : null;
    if (ok === null) return { status: "unknown", summary: "缺 report.json", source: null };
    return {
      status: ok ? "pass" : "fail",
      summary: `${countOf(data?.findings) ?? 0} 条配置判定`,
      source: "report.json ok + findings",
    };
  }
  if (kind === "asset-closure") {
    const artifact = await reader.get(runId, dir, "closure.json");
    const data = asRecord(artifact?.data);
    const ok = typeof data?.ok === "boolean" ? data.ok as boolean : null;
    if (ok === null) return { status: "unknown", summary: "缺 closure.json", source: null };
    return {
      status: ok ? "pass" : "fail",
      summary: `${countOf(data?.findings) ?? 0} 条引用判定`,
      source: "closure.json ok + findings",
    };
  }
  if (kind === "preflight-budget") {
    const artifact = await reader.get(runId, dir, "budget.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 budget.json", source: null };
    const total = typeof data.totalMib === "number" ? `${data.totalMib} MiB` : "未提供";
    return {
      status: data.overBudget === true ? "fail" : "pass",
      summary: `预测 ${total}`,
      source: "budget.json overBudget + totalMib",
    };
  }
  if (kind === "glyph-audit") {
    const artifact = await reader.get(runId, dir, "glyph.json");
    const data = asRecord(artifact?.data);
    const missing = countOf(data?.missing);
    if (missing === null) return { status: "unknown", summary: "缺 glyph.json", source: null };
    return {
      status: missing === 0 ? "pass" : "fail",
      summary: `缺字 ${missing}`,
      source: "glyph.json missing",
    };
  }
  if (kind === "contrast-audit" || kind === "pseudo-audit") {
    const file = kind === "contrast-audit" ? "contrast.json" : "pseudo.json";
    const artifact = await reader.get(runId, dir, file);
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: `缺 ${file}`, source: null };
    return {
      status: data.blocking === true ? "fail" : "pass",
      summary: `${countOf(data.findings) ?? 0} 条判定`,
      source: `${file} blocking + findings`,
    };
  }
  if (kind === "patrol") {
    const artifact = await reader.get(runId, dir, "result.json");
    const data = asRecord(artifact?.data);
    const status = strOf(data, "status");
    if (status === null) return { status: "unknown", summary: "缺 result.json", source: null };
    return {
      status: status === "checks-passed" ? "pass" : "fail",
      summary: status,
      source: "result.json status",
    };
  }
  if (kind === "asset-truth") {
    const artifact = await reader.get(runId, dir, "ledger.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 ledger.json", source: null };
    const status = strOf(data, "status");
    const summary = asRecord(data.summary);
    const mapped: RunStatus = status === "wired" ? "pass" : status === "unverified" ? "unknown" : "fail";
    return {
      status: mapped,
      summary: `objects=${numOf(summary, "objects") ?? "未提供"} wired=${numOf(summary, "wired") ?? "未提供"} violations=${numOf(summary, "contractViolations") ?? "未提供"} high=${numOf(summary, "high") ?? "未提供"}`,
      source: "ledger.json status + summary.*",
    };
  }
  if (kind === "coverage") {
    const artifact = await reader.get(runId, dir, "report.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 report.json", source: null };
    const status = strOf(data, "status");
    const space = asRecord(data.space);
    const mapped: RunStatus = status === "covered" ? "pass"
      : status === "unverified" || status === "no-traces" ? "unknown" : "fail";
    return {
      status: mapped,
      summary: `空间 ${numOf(space, "visited") ?? "未提供"}/${numOf(space, "declared") ?? "未提供"}（${numOf(space, "percent") ?? "未提供"}%）· 轨迹 ${numOf(asRecord(data.traces), "consumed") ?? "未提供"} 条`,
      source: "report.json status + space.*",
    };
  }
  if (kind === "impact") {
    const artifact = await reader.get(runId, dir, "report.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 report.json", source: null };
    const status = strOf(data, "status");
    const runtime = asRecord(data.runtime);
    return {
      status: status === "resolved" ? "pass" : "unknown",
      summary: `测试 ${countOf(runtime?.tests) ?? "未提供"}/${numOf(runtime, "totalTests") ?? "未提供"} · 编译 ${numOf(asRecord(data.compile), "modules") ?? "未提供"} 模块`,
      source: "report.json status + runtime.* + compile.modules",
    };
  }
  if (kind === "reflect") {
    const artifact = await reader.get(runId, dir, "reflect.json");
    const data = asRecord(artifact?.data);
    if (!data) return { status: "unknown", summary: "缺 reflect.json", source: null };
    const verdict = strOf(data, "verdict");
    const reg = asRecord(data.regression);
    const mapped: RunStatus = verdict === "pass" ? "pass" : verdict === "fail" ? "fail" : "unknown";
    const regPart = reg
      ? ` reg=new${countOf(reg.new) ?? 0}/fix${countOf(reg.resolved) ?? 0}/stay${countOf(reg.persistent) ?? 0}` : "";
    return {
      status: mapped,
      summary: `clusters=${countOf(data.clusters) ?? 0} violations=${numOf(data, "violations") ?? 0}${regPart}`,
      source: "reflect.json verdict + clusters + regression.*",
    };
  }
  return { status: "unknown", summary: "未识别的产物类型", source: null };
}

async function collectEvidence(dir: string): Promise<EvidenceFile[]> {
  let names: string[] = [];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .sort()
      .slice(0, 8);
  } catch {
    return [];
  }
  const files: EvidenceFile[] = [];
  for (const name of names) {
    try {
      const info = await stat(join(dir, name));
      let sha256: string | null = null;
      if (info.size <= 262_144) {
        sha256 = createHash("sha256").update(await readFile(join(dir, name))).digest("hex");
      }
      files.push({ name, bytes: info.size, sha256 });
    } catch {
      // 单文件读失败不影响整份看板
    }
  }
  return files;
}

interface ScannedRun {
  record: RunRecord;
  dir: string;
}

interface ScanOutcome {
  items: ScannedRun[];
  scanned: number;
  ignored: number;
  filteredOut: number;
  unidentified: number;
}

async function scanRuns(
  root: string, runsDir: string | undefined, limit: number, filters: RunFilters = {},
): Promise<ScanOutcome> {
  const base = runsRoot(root, runsDir);
  let entries: { name: string; dir: string; at: string }[] = [];
  try {
    entries = await Promise.all((await readdir(base, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(async entry => {
        const dir = join(base, entry.name);
        let at = "";
        try {
          at = (await stat(dir)).mtime.toISOString();
        } catch {
          at = "";
        }
        return { name: entry.name, dir, at };
      }));
  } catch {
    return { items: [], scanned: 0, ignored: 0, filteredOut: 0, unidentified: 0 };
  }
  // 看板自身的输出不是被测事实：视图产物不回流进账本，否则每跑一次看板都会改变统计。
  const ignored = entries.filter(entry => classifyRun(entry.name) === "dashboard").length;
  entries = entries.filter(entry => classifyRun(entry.name) !== "dashboard");
  const scanned = entries.length;
  entries.sort((a, b) => (a.at < b.at ? 1 : -1));

  const reader = makeReader();
  const filtering = (filters.project ?? "").trim() !== "" || (filters.build ?? "").trim() !== "";

  // 先读身份再截 limit：否则过滤条件下会被 limit 砍掉的旧运行永远进不了候选。
  const matched: ScannedRun[] = [];
  let filteredOut = 0;
  let unidentified = 0;
  for (const item of entries) {
    const kind = classifyRun(item.name);
    const identity = await readIdentity(kind, file => reader.get(item.name, item.dir, file).then(entry => entry?.data ?? null));
    if (filtering) {
      const verdict = matchFilters(identity, filters);
      if (verdict === "mismatch") { filteredOut += 1; continue; }
      if (verdict === "unidentified") { unidentified += 1; continue; }
    } else if (!isIdentified(identity)) {
      unidentified += 1;
    }
    // 到达 limit 后仍然继续数身份：filteredOut / unidentified 是全量事实，
    // 只有 collected 受 limit 限制，否则「排除了多少个」会随 limit 变化。
    if (matched.length >= limit) continue;
    const { status, summary, source } = await summarizeRun(kind, item.dir, item.name, reader);
    matched.push({
      dir: item.dir,
      record: {
        id: item.name, kind, at: item.at, status, summary, statusSource: source,
        identity,
        evidence: await collectEvidence(item.dir),
      },
    });
  }
  return { items: matched, scanned, ignored, filteredOut, unidentified };
}

/** 对外保持旧签名：只返回运行记录（不含目录）。 */
export async function collectRuns(
  root: string, runsDir?: string, limit = 200,
): Promise<RunRecord[]> {
  return (await scanRuns(root, runsDir, limit)).items.map(item => item.record);
}

const latest = (items: readonly ScannedRun[], kind: string): ScannedRun | undefined =>
  items.find(item => item.record.kind === kind);

const pedOf = (runId: string, file: string, field: string, artifact: Artifact | null): Pedigree | null =>
  artifact === null ? null : { runId, file, field, sha256: artifact.sha256 };

const metric = (
  label: string, value: number | string | null, detail: string | null,
  pedigree: Pedigree | null, unit: string | null = null,
): Metric => ({ label, value, unit, detail, pedigree });

function missingCard(id: string, title: string, why: string): Card {
  return { id, title, status: "empty", conclusion: why, metrics: [], formula: null, sample: [], note: null };
}

const countText = (value: number | null): string => value === null ? "未提供" : String(value);

async function coverageCard(item: ScannedRun, reader: Reader): Promise<Card> {
  const artifact = await reader.get(item.record.id, item.dir, "report.json");
  const report = asRecord(artifact?.data);
  if (!report) {
    return missingCard("coverage", "覆盖率账本", "最新 coverage 运行缺少 report.json；先重跑 coverage，不拿旧数据补位。");
  }
  const space = asRecord(report.space);
  const actions = asRecord(report.actionTypes);
  const interactables = asRecord(report.interactables);
  const traces = asRecord(report.traces);
  const variety = asRecord(report.variety);
  const unverified = Array.isArray(report.unverified) ? report.unverified : [];
  const mismatches = Array.isArray(report.mismatches) ? report.mismatches : [];
  const breaches = Array.isArray(report.floorBreaches) ? report.floorBreaches : [];
  const status = strOf(report, "status");
  const scopeSha = strOf(report, "scopeSha256");

  let cardStatus: CardStatus = status === "covered" ? "ok"
    : status === "below-floor" ? "attention"
      : status === "unverified" ? "unknown" : "blocked";
  if (unverified.length > 0 && cardStatus === "ok") cardStatus = "unknown";
  if (mismatches.length > 0) cardStatus = "blocked";

  const conclusions: Record<string, string> = {
    covered: "覆盖达标", "below-floor": "低于人工下限", unverified: "存在未判定项",
    "no-traces": "没有可用轨迹", "scope-mismatch": "范围声明与轨迹不符",
  };
  const conclusion = `${strOf(report, "targetId") ?? "未知目标"} · ${conclusions[status ?? ""] ?? status ?? "状态未提供"}`;

  return {
    id: "coverage",
    title: "覆盖率账本",
    status: cardStatus,
    conclusion,
    metrics: [
      metric("空间覆盖", numOf(space, "percent"), `${countText(numOf(space, "visited"))} / ${countText(numOf(space, "declared"))} 格`, pedOf(item.record.id, "report.json", "space.percent", artifact), "%"),
      metric("动作覆盖", numOf(actions, "percent"), `${countText(numOf(actions, "visited"))} / ${countText(numOf(actions, "declared"))} 个动作`, pedOf(item.record.id, "report.json", "actionTypes.percent", artifact), "%"),
      metric("交互对象覆盖", numOf(interactables, "percent"), `${countText(numOf(interactables, "visited"))} / ${countText(numOf(interactables, "declared"))} 个对象`, pedOf(item.record.id, "report.json", "interactables.percent", artifact), "%"),
      metric("轨迹样本", numOf(traces, "steps"), `${countText(numOf(traces, "consumed"))} 条轨迹 · 走完 ${countText(numOf(traces, "completedRuns"))} 条`, pedOf(item.record.id, "report.json", "traces.steps", artifact), "步"),
      metric("状态变体", numOf(variety, "distinctCaseStates"), `不同状态指纹 ${countText(numOf(variety, "distinctStateHashes"))} · 完成格 ${countText(numOf(space, "completedCells"))}`, pedOf(item.record.id, "report.json", "variety.distinctCaseStates", artifact)),
      metric("未判定", unverified.length, reasonsOf(unverified) || null, pedOf(item.record.id, "report.json", "unverified", artifact)),
      metric("范围不符", mismatches.length, reasonsOf(mismatches) || null, pedOf(item.record.id, "report.json", "mismatches", artifact)),
    ],
    formula: "visited / declared；分母来自人工范围声明，工具不推断地图",
    sample: [item.record.id],
    note: [
      `scopeSha256=${scopeSha ? scopeSha.slice(0, 12) : "未提供"}`,
      numOf(asRecord(report.floors), "spacePercent") === null ? "floors：未声明下限" : "floors：已声明",
      breaches.length > 0 ? `下限突破口 ${breaches.length} 处` : null,
      "逐条轨迹与跳过原因在 report.json 的 traces 段。",
      strOf(report, "provenance") ? `分母来源：${strOf(report, "provenance")!.slice(0, 180)}` : null,
    ].filter((value): value is string => value !== null).join(" · "),
  };
}

async function assetCard(item: ScannedRun, reader: Reader): Promise<Card> {
  const artifact = await reader.get(item.record.id, item.dir, "ledger.json");
  const ledger = asRecord(artifact?.data);
  if (!ledger) {
    return missingCard("asset-truth", "资产真值", "最新 asset-truth 运行缺少 ledger.json；不拿旧台账补位。");
  }
  const summary = asRecord(ledger.summary);
  const status = strOf(ledger, "status");
  const high = numOf(summary, "high");
  const cardStatus: CardStatus = status === "wired" ? "ok"
    : status === "unverified" ? "unknown"
      : high !== null && high > 0 ? "blocked" : "attention";
  const contractSha = strOf(ledger, "contractSha256");

  return {
    id: "asset-truth",
    title: "资产真值",
    status: cardStatus,
    conclusion: `${strOf(ledger, "targetId") ?? "未知目标"} · ${status ?? "状态未提供"}`,
    metrics: [
      metric("对象数", numOf(summary, "objects"), null, pedOf(item.record.id, "ledger.json", "summary.objects", artifact)),
      metric("已接线", numOf(summary, "wired"), null, pedOf(item.record.id, "ledger.json", "summary.wired", artifact)),
      metric("契约违反", numOf(summary, "contractViolations"), null, pedOf(item.record.id, "ledger.json", "summary.contractViolations", artifact)),
      metric("无法验证", numOf(summary, "unverified"), "「查不了」不是「没问题」", pedOf(item.record.id, "ledger.json", "summary.unverified", artifact)),
      metric("声明为占位", numOf(summary, "declaredPrimitive"), null, pedOf(item.record.id, "ledger.json", "summary.declaredPrimitive", artifact)),
      metric("判定条数", numOf(summary, "findings"), null, pedOf(item.record.id, "ledger.json", "summary.findings", artifact)),
      metric("高危", numOf(summary, "high"), null, pedOf(item.record.id, "ledger.json", "summary.high", artifact)),
    ],
    formula: "summary.* 原样搬运：判定由 asset-truth 产出，看板不重算、不改写",
    sample: [item.record.id],
    note: `contractSha256=${contractSha ? contractSha.slice(0, 12) : "未提供"} · 逐对象明细在 ledger.json 的 rows 段。`,
  };
}

async function impactCard(item: ScannedRun, reader: Reader): Promise<Card> {
  const artifact = await reader.get(item.record.id, item.dir, "report.json");
  const report = asRecord(artifact?.data);
  if (!report) {
    return missingCard("impact", "影响图 / TIA", "最新 impact 运行缺少 report.json；不拿旧报告补位。");
  }
  const runtime = asRecord(report.runtime);
  const compile = asRecord(report.compile);
  const graph = asRecord(report.graph);
  const contracts = Array.isArray(report.contracts) ? report.contracts : [];
  const impacted = contracts.filter(entry => asRecord(entry)?.impacted === true).length;
  const unresolved = Array.isArray(report.unresolved) ? report.unresolved : [];
  const status = strOf(report, "status");
  const changed = Array.isArray(report.changed) ? report.changed.filter((value): value is string => typeof value === "string") : [];

  return {
    id: "impact",
    title: "影响图 / TIA",
    status: status === "resolved" ? "ok" : "unknown",
    conclusion: changed.length > 0 ? `${changed.join(", ")} → ${status ?? "状态未提供"}` : `改动 ${status ?? "未提供"}`,
    metrics: [
      metric("运行期测试", numOf(runtime, "ratio"), `${countText(countOf(runtime?.tests))} / ${countText(numOf(runtime, "totalTests"))} 个测试文件`, pedOf(item.record.id, "report.json", "runtime.ratio", artifact), "%"),
      metric("类型检查模块", numOf(compile, "modules"), null, pedOf(item.record.id, "report.json", "compile.modules", artifact)),
      metric("图规模", numOf(graph, "files"), `${countText(numOf(graph, "edges"))} 条边 · ${countText(numOf(graph, "tests"))} 个测试文件 · ${countText(numOf(graph, "externalSpecifiers"))} 个外部包`, pedOf(item.record.id, "report.json", "graph.files", artifact), "文件"),
      metric("契约需重跑", impacted, `共 ${contracts.length} 条契约`, pedOf(item.record.id, "report.json", "contracts[].impacted", artifact)),
      metric("动态盲区", unresolved.length, "非字面量动态导入；>0 时必须全量", pedOf(item.record.id, "report.json", "unresolved", artifact)),
      metric("强制全量", report.fullSuiteRequired === true ? "是" : "否", Array.isArray(report.alwaysRun) ? `alwaysRun=${report.alwaysRun.length}` : null, pedOf(item.record.id, "report.json", "fullSuiteRequired", artifact)),
    ],
    formula: "运行期测试 = 逆向 import 闭包命中的测试文件 / 声明范围内测试文件总数",
    sample: [item.record.id],
    note: Array.isArray(report.limits) ? `边界：${report.limits.join("；").slice(0, 240)}` : "未声明边界。",
  };
}

async function diffCard(item: ScannedRun, reader: Reader): Promise<Card> {
  const artifact = await reader.get(item.record.id, item.dir, "diff.json");
  const diff = asRecord(artifact?.data);
  if (!diff) {
    return missingCard("preflight-diff", "增量看板", "最新 preflight-diff 运行缺少 diff.json。");
  }
  const comparable = diff.comparable === true;
  const introduced = countOf(diff.introduced);
  const persistent = countOf(diff.persistent);
  const resolved = countOf(diff.resolved);
  const reason = strOf(diff, "reason");
  return {
    id: "preflight-diff",
    title: "增量看板",
    status: comparable ? (introduced === 0 ? "ok" : "attention") : "unknown",
    conclusion: comparable
      ? `新增 ${countText(introduced)} · 持续 ${countText(persistent)} · 消失 ${countText(resolved)}`
      : `不可比：${reason ?? "两次检查面不一致"}（不给出增量结论）`,
    metrics: comparable ? [
      metric("新增", introduced, null, pedOf(item.record.id, "diff.json", "introduced", artifact)),
      metric("持续", persistent, null, pedOf(item.record.id, "diff.json", "persistent", artifact)),
      metric("消失", resolved, null, pedOf(item.record.id, "diff.json", "resolved", artifact)),
    ] : [
      metric("新增", null, "不可比，按未提供计", pedOf(item.record.id, "diff.json", "introduced", artifact)),
      metric("持续", null, "不可比，按未提供计", pedOf(item.record.id, "diff.json", "persistent", artifact)),
      metric("消失", null, "不可比，按未提供计", pedOf(item.record.id, "diff.json", "resolved", artifact)),
    ],
    formula: "按检查项身份做集合差；comparable=false 时差集不成立",
    sample: [item.record.id],
    note: comparable ? null
      : `原始计数 introduced=${countText(introduced)} / persistent=${countText(persistent)} / resolved=${countText(resolved)} 仅记录，不作为增量结论。`,
  };
}

async function reflectCard(item: ScannedRun, reader: Reader): Promise<Card> {
  const artifact = await reader.get(item.record.id, item.dir, "reflect.json");
  const data = asRecord(artifact?.data);
  if (!data) {
    return missingCard("reflect", "反思 / 回归", "最新 reflect 运行缺少 reflect.json；先 reflect --case <dir>。");
  }
  const verdict = strOf(data, "verdict");
  const clusters = Array.isArray(data.clusters) ? data.clusters : [];
  const reg = asRecord(data.regression);
  const source = asRecord(data.source);
  const retry = data.retryRecommended === true;
  const cardStatus: CardStatus = verdict === "pass" ? "ok" : verdict === "fail" ? "blocked" : "unknown";
  const ruleIds = clusters
    .map(entry => strOf(asRecord(entry), "ruleId"))
    .filter((value): value is string => value !== null);
  const noBaseline = reg ? null : "未提供基线";
  return {
    id: "reflect",
    title: "反思 / 回归",
    status: cardStatus,
    conclusion: `${verdict ?? "状态未提供"} · 缺陷簇 ${countText(countOf(clusters))} · 违规 ${countText(numOf(data, "violations"))} · ${retry ? "建议重跑" : "不建议重跑"}`,
    metrics: [
      metric("缺陷簇", countOf(clusters), ruleIds.length ? ruleIds.join("、") : null, pedOf(item.record.id, "reflect.json", "clusters", artifact)),
      metric("违规", numOf(data, "violations"), null, pedOf(item.record.id, "reflect.json", "violations", artifact)),
      metric("断言", numOf(data, "checks"), null, pedOf(item.record.id, "reflect.json", "checks", artifact)),
      metric("回归新增", reg ? countOf(reg.new) : null, noBaseline, pedOf(item.record.id, "reflect.json", "regression.new", artifact)),
      metric("回归已修复", reg ? countOf(reg.resolved) : null, noBaseline, pedOf(item.record.id, "reflect.json", "regression.resolved", artifact)),
      metric("回归仍在", reg ? countOf(reg.persistent) : null, noBaseline, pedOf(item.record.id, "reflect.json", "regression.persistent", artifact)),
      metric("未复检", reg ? countOf(reg.notRechecked) : null, "不算已修复", pedOf(item.record.id, "reflect.json", "regression.notRechecked", artifact)),
      metric("重试建议", retry ? "建议重跑" : "不建议重跑", strOf(data, "retryReason"), pedOf(item.record.id, "reflect.json", "retryRecommended", artifact)),
    ],
    formula: "verdict / clusters / regression 原样搬运 reflect.json；看板不重算、不编造严重度",
    sample: [item.record.id],
    note: [
      source ? `来源 case=${strOf(source, "case") ?? "未提供"}${strOf(source, "baseline") ? ` · baseline=${strOf(source, "baseline")}` : ""}` : null,
      reg?.checkSurfaceChanged === true ? "两次检查面不一致，回归仅供参考" : null,
      "只读结构化断言，不是视觉观察；严重度未由规则提供，不分级。",
    ].filter((value): value is string => value !== null).join(" · "),
  };
}

async function funnelCard(root: string, items: readonly ScannedRun[], filters: RunFilters = {}): Promise<Card> {
  const cases = items.filter(item => item.record.kind === "case");
  const repros = items.filter(item => item.record.kind === "repro");
  const replays = items.filter(item => item.record.kind === "repro-replay");
  const replaySame = replays.filter(item => item.record.status === "pass");
  const minimizers = items.filter(item => item.record.kind === "repro-minimize");
  const minimized = minimizers.filter(item => item.record.status === "pass");

  let promoted: number | null = null;
  let promotedNote: string | null = null;
  try {
    const entries = await listPromoted(root);
    if (filters.build) {
      promotedNote = "固化注册表没有构建哈希；只统计当前已命中构建的运行所引用的固化记录，不能推断其余记录属于本构建。";
      const matchedIds = new Set(items.map(item => item.record.identity.reproId).filter(Boolean));
      promoted = entries.filter(entry => (!filters.project || entry.game === filters.project) && matchedIds.has(entry.id)).length;
    } else {
      promoted = entries.filter(entry => !filters.project || entry.game === filters.project).length;
    }
  } catch {
    promotedNote = "固化注册表不可读：promoted 记为未提供，不按 0 计。";
  }

  const sample = [...cases, ...repros, ...replaySame, ...minimized].map(item => item.record.id);
  return {
    id: "funnel",
    title: "缺陷漏斗",
    status: minimized.length > 0 ? "ok" : "empty",
    conclusion: `发现 ${cases.length + repros.length} → 重放一致 ${replaySame.length} → 最小化 ${minimized.length} → 固化 ${promoted ?? "未提供"}`,
    metrics: [
      metric("发现", cases.length + repros.length, `${cases.length} case · ${repros.length} repro`, null),
      metric("重放一致", replaySame.length, `${replays.length} 次重放中判 same`, null),
      metric("最小化", minimized.length, `${minimizers.length} 次最小化中 verifiedSame`, null),
      metric("已固化", promoted, ".playraanger-local/repro-registry.json 的 cases 数", null),
    ],
    formula: "按 runs/<id>/ 前缀与 verdict.json(state) / result.json(verifiedSame) 计数；固化取注册表 cases 数",
    sample: sample.slice(0, 100),
    note: [
      `样本 ${sample.length} 个运行${sample.length > 100 ? "（账本只列前 100 个）" : ""}。`,
      "某一层为 0 可能是「没跑」：漏斗只报计数，不推断原因。",
      "聚合数字按样本集复算；每个样本 run 的证据文件与 sha256 见「逐个运行」表。",
      promotedNote,
    ].filter((value): value is string => value !== null).join(" "),
  };
}

async function perfTrends(items: readonly ScannedRun[], reader: Reader): Promise<Trend[]> {
  const groups = new Map<string, TrendPoint[]>();
  for (const item of items.filter(entry => entry.record.kind === "perf-gate")) {
    const artifact = await reader.get(item.record.id, item.dir, "perf.json");
    const data = asRecord(artifact?.data);
    const label = strOf(data, "label") ?? "未标注";
    const stats = asRecord(data?.stats);
    const value = numOf(stats, "p95Ms");
    const point: TrendPoint = {
      runId: item.record.id,
      at: item.record.at,
      value,
      note: value === null ? "缺少 stats.p95Ms"
        : `samples=${countText(numOf(stats, "samples"))} · stalls=${countText(numOf(stats, "stalls"))}`,
      sha256: artifact?.sha256 ?? null,
    };
    groups.set(label, [...(groups.get(label) ?? []), point]);
  }

  const trends: Trend[] = [];
  for (const [label, points] of groups) {
    points.sort((a, b) => (a.at < b.at ? -1 : 1));
    const valid = points.filter(point => point.value !== null);
    const comparable = valid.length >= 2;
    const reason = comparable ? null
      : points.length < 2 ? "只有 1 个样本，不构成趋势"
        : `有效样本 ${valid.length} 个（<2），不构成趋势`;
    const values = valid.map(point => point.value as number);
    trends.push({
      id: `perf:${label}`,
      label,
      metric: "p95 帧时间",
      unit: "ms",
      comparable,
      reason,
      points,
      min: comparable ? Math.min(...values) : null,
      max: comparable ? Math.max(...values) : null,
      formula: "按 perf.json label 分组，取 stats.p95Ms；≥2 个有效样本才计算 min/max（不插值、不拟合）",
    });
  }
  return trends;
}

async function collectAnnotations(items: readonly ScannedRun[], reader: Reader): Promise<Annotation[]> {
  const annotations: Annotation[] = [];
  for (const item of items.filter(entry => entry.record.kind === "visual")) {
    const artifact = await reader.get(item.record.id, item.dir, "visual-evidence.json");
    const data = asRecord(artifact?.data);
    if (!data) continue;
    for (const field of ["modelNote", "modelSummary"] as const) {
      const text = strOf(data, field);
      if (text && text.trim() !== "") {
        annotations.push({ runId: item.record.id, file: "visual-evidence.json", field, text, sha256: artifact?.sha256 ?? null });
      }
    }
  }
  return annotations;
}

/**
 * 构建分组：projectId × buildHash × commit × platform × ruleVersion。
 * 认不出构建身份的运行单独成组、排在最后，整行写「未提供」——不并进任何项目，也不悄悄丢掉。
 */
function groupBuilds(records: readonly RunRecord[]): BuildGroup[] {
  const groups = new Map<string, BuildGroup>();
  for (const record of records) {
    const identity = record.identity;
    const identified = isIdentified(identity);
    const key = [
      identified ? "1" : "0",
      identity.projectId ?? "\u0000", identity.buildHash ?? "\u0000", identity.commit ?? "\u0000",
      identity.platform ?? "\u0000", identity.ruleVersion ?? "\u0000",
    ].join("|");
    const group = groups.get(key) ?? {
      identified,
      projectId: identity.projectId,
      buildHash: identity.buildHash,
      commit: identity.commit,
      platform: identity.platform,
      ruleVersion: identity.ruleVersion,
      runs: 0, pass: 0, fail: 0, unknown: 0, info: 0, latestAt: null, sample: [],
    };
    group.runs += 1;
    group[record.status] += 1;
    if (record.at !== "" && (group.latestAt === null || record.at > group.latestAt)) group.latestAt = record.at;
    if (group.sample.length < 20) group.sample.push(record.id);
    groups.set(key, group);
  }
  const known = (group: BuildGroup): boolean =>
    group.projectId !== null || group.buildHash !== null || group.commit !== null;
  const sortKey = (group: BuildGroup): string =>
    [group.projectId ?? "", group.buildHash ?? "", group.commit ?? "", group.platform ?? "", group.ruleVersion ?? ""].join("|");
  return [...groups.values()].sort((a, b) => {
    // 先按「有没有构建身份」再按 key：缺证据的组排最后，不装作第一个构建。
    if (a.identified !== b.identified) return a.identified ? -1 : 1;
    if (known(a) !== known(b)) return known(a) ? -1 : 1;
    const left = sortKey(a);
    const right = sortKey(b);
    // 用码位序而不是 localeCompare：区域排序会把「~」这类符号排到字母前面。
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

const cleanGameId = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : null;

/**
 * 缺陷链：把同一个 reproId 在录制 / 重放 / 最小化 / 固化之间的运行串起来。
 * 只描述「证据走到哪一步」，**不描述缺陷是否修好**——重放判 same 说明复现成功，恰恰意味着缺陷还在。
 */
async function defectChains(root: string, records: readonly RunRecord[], filters: RunFilters = {}): Promise<DefectChain[]> {
  const chains = new Map<string, DefectChain>();
  const ensure = (reproId: string): DefectChain => {
    const existing = chains.get(reproId);
    if (existing) return existing;
    const created: DefectChain = {
      reproId, projectId: null, platform: null, ruleIds: [], runs: [],
      minimizedTo: null, promoted: null, reach: "captured", origin: "runs", note: "",
    };
    chains.set(reproId, created);
    return created;
  };

  for (const record of records) {
    const reproId = record.identity.reproId;
    if (reproId === null) continue;
    const chain = ensure(reproId);
    chain.runs.push({ runId: record.id, kind: record.kind, status: record.status, at: record.at });
    chain.projectId = chain.projectId ?? record.identity.projectId;
    chain.platform = chain.platform ?? record.identity.platform;
    if (chain.ruleIds.length === 0 && record.identity.ruleIds.length > 0) chain.ruleIds = record.identity.ruleIds;
    if (record.identity.minimizedReproId !== null) chain.minimizedTo = record.identity.minimizedReproId;
  }

  let promotedEntries: Awaited<ReturnType<typeof listPromoted>> = [];
  let registryReadable = true;
  try {
    promotedEntries = await listPromoted(root);
  } catch {
    registryReadable = false;
  }
  const promotedIds = new Set(promotedEntries.map(entry => entry.id));

  for (const chain of chains.values()) {
    chain.runs.sort((a, b) => (a.at === b.at ? a.runId.localeCompare(b.runId) : a.at < b.at ? -1 : 1));
    chain.promoted = registryReadable ? promotedIds.has(chain.reproId) : null;
    const minimized = chain.runs.some(run => run.kind === "repro-minimize" && run.status === "pass");
    const replayed = chain.runs.some(run => run.kind === "repro-replay");
    chain.reach = chain.promoted === true ? "promoted"
      : minimized ? "minimized" : replayed ? "replayed" : "captured";

    const replays = chain.runs.filter(run => run.kind === "repro-replay");
    const notes: string[] = [];
    if (replays.length > 0) {
      notes.push(`重放 ${replays.length} 次（pass ${replays.filter(run => run.status === "pass").length} / fail ${replays.filter(run => run.status === "fail").length} / unknown ${replays.filter(run => run.status === "unknown").length}）`);
    }
    if (chain.minimizedTo !== null) notes.push(`最小化 → ${chain.minimizedTo}`);
    if (!registryReadable) notes.push("固化注册表不可读：promoted 记为未知，不按 false 计。");
    chain.note = notes.join(" · ");
  }

  if (registryReadable) {
    for (const entry of promotedEntries) {
      if (chains.has(entry.id)) continue;
      if (filters.project && entry.game !== filters.project) continue;
      // 注册表不带构建身份，不能把孤立记录强行归到本次构建。
      if (filters.build) continue;
      chains.set(entry.id, {
        reproId: entry.id,
        projectId: cleanGameId(entry.game),
        platform: cleanGameId(entry.platform),
        ruleIds: entry.ruleIds ?? [],
        runs: [],
        minimizedTo: null,
        promoted: true,
        reach: "promoted",
        origin: "registry",
        note: "runs/ 里没有这条记录（可能已被 clean 清理）；身份来自固化注册表，不代表本轮重跑过。",
      });
    }
  }

  return [...chains.values()].sort((a, b) => a.reproId.localeCompare(b.reproId));
}

/**
 * 参与基线比较的检查面。
 * 收进来的判据只有一条：**这一类的 `pass` 意味着「被检查的性质成立」**。
 * 因此 `repro-replay` / `repro-minimize` / `matrix` 明确排除——它们 pass 表示复现成功或结果稳定，
 * 从 pass 变 fail 只说明复现不稳，**不等于缺陷被修复**；把它们放进来会造出假的「已修复」。
 */
const BASELINE_SURFACES: ReadonlySet<string> = new Set([
  "check", "asset-truth", "asset-closure", "coverage", "patrol",
  "preflight-rules", "preflight-budget", "preflight-diff", "preflight-suite",
  "glyph-audit", "contrast-audit", "pseudo-audit", "structure", "perf-gate", "l6",
]);

function latestVerdict(
  records: readonly RunRecord[], projectId: string, kind: string,
): SurfaceVerdict | null {
  const candidates = records
    .filter(record => record.kind === kind
      && record.identity.projectId === projectId
      && record.status !== "info")
    .sort((a, b) => (a.at === b.at ? b.id.localeCompare(a.id) : a.at < b.at ? 1 : -1));
  const first = candidates[0];
  if (!first) return null;
  return {
    runId: first.id,
    status: first.status,
    at: first.at,
    buildHash: first.identity.buildHash,
    commit: first.identity.commit,
    platform: first.identity.platform,
    ruleVersion: first.identity.ruleVersion,
    contractSha256: first.identity.contractSha256,
    scopeSha256: first.identity.scopeSha256,
  };
}

const changed = (from: string | null, to: string | null): boolean | null =>
  from === null || to === null ? null : from !== to;

/**
 * 基线比较（P0-2 的核心）：同一项目、同一检查面、判定口径没变，才允许说「回归 / 修复」。
 * 三条不许：
 * - 不许跨项目比（projectId 为空的一侧直接不参与）；
 * - 不许把「这次没跑」说成「已修复」（not-run 单独一态）；
 * - 不许在规则版本 / 契约 / 范围变了时给结论（incomparable）。
 */
export function compareLedgers(
  current: { runs: readonly RunRecord[]; filters: { project: string | null; build: string | null } },
  baseline: DashboardLedger,
  source: string,
): BaselineComparison {
  const filters: RunFilters = { project: current.filters.project, build: current.filters.build };
  const filtering = (filters.project ?? "").trim() !== "" || (filters.build ?? "").trim() !== "";
  const baselineRuns = baseline.runs.filter(record => {
    if (!record || typeof record !== "object" || !("identity" in record)) return false;
    return filtering ? matchFilters(record.identity, filters) === "match" : true;
  });

  const surfaces = new Map<string, { projectId: string; kind: string }>();
  const addSurface = (records: readonly RunRecord[]) => {
    for (const record of records) {
      const projectId = record.identity.projectId;
      if (projectId === null || !BASELINE_SURFACES.has(record.kind)) continue;
      surfaces.set(`${projectId}/${record.kind}`, { projectId, kind: record.kind });
    }
  };
  addSurface(current.runs);
  addSurface(baselineRuns);

  const transitions: SurfaceTransition[] = [];
  for (const { projectId, kind } of [...surfaces.values()].sort((a, b) => `${a.projectId}/${a.kind}`.localeCompare(`${b.projectId}/${b.kind}`))) {
    const from = latestVerdict(baselineRuns, projectId, kind);
    const to = latestVerdict(current.runs, projectId, kind);
    const surface = `${projectId}/${kind}`;
    const buildChanged = changed(from?.buildHash ?? null, to?.buildHash ?? null);
    const ruleVersionChanged = changed(from?.ruleVersion ?? null, to?.ruleVersion ?? null);

    if (from === null || to === null) {
      transitions.push({
        surface, projectId, kind, from, to,
        transition: "not-run",
        comparable: false,
        reason: from === null
          ? "基线里没有这个项目的该检查面（可能没跑，也可能已被清理）；不算回归也不算修复。"
          : "本次语料里没有这个检查面的运行（可能没跑，也可能超出 limit）；不算修复。",
        buildChanged, ruleVersionChanged,
      });
      continue;
    }

    const mismatch = [
      from.platform !== null && to.platform !== null && from.platform !== to.platform
        ? `平台不同（${from.platform} → ${to.platform}）` : null,
      ruleVersionChanged === true ? `规则/配置版本变了（${from.ruleVersion} → ${to.ruleVersion}）` : null,
      changed(from.contractSha256, to.contractSha256) === true ? "资产契约哈希变了：判定标准不是同一套" : null,
      changed(from.scopeSha256, to.scopeSha256) === true ? "覆盖率范围哈希变了：分母不是同一套" : null,
    ].filter((value): value is string => value !== null);

    if (mismatch.length > 0) {
      transitions.push({
        surface, projectId, kind, from, to,
        transition: "incomparable",
        comparable: false,
        reason: mismatch.join("；"),
        buildChanged, ruleVersionChanged,
      });
      continue;
    }

    if (from.status === "unknown" || to.status === "unknown") {
      transitions.push({
        surface, projectId, kind, from, to,
        transition: "unverifiable",
        comparable: false,
        reason: `有一侧判不出状态（${from.status} → ${to.status}）；不给回归/修复结论。`,
        buildChanged, ruleVersionChanged,
      });
      continue;
    }

    const transition: Transition = from.status === to.status ? "unchanged"
      : from.status === "pass" && to.status === "fail" ? "regression" : "fixed";
    transitions.push({
      surface, projectId, kind, from, to,
      transition,
      comparable: true,
      reason: null,
      buildChanged, ruleVersionChanged,
    });
  }

  const count = (value: Transition): number => transitions.filter(item => item.transition === value).length;
  return {
    source,
    generatedAt: baseline.generatedAt ?? null,
    comparable: count("regression") + count("fixed") + count("unchanged"),
    incomparable: count("incomparable"),
    regression: count("regression"),
    fixed: count("fixed"),
    unchanged: count("unchanged"),
    notRun: count("not-run"),
    unverifiable: count("unverifiable"),
    transitions,
    notes: [
      "只比较同一项目、同一检查面的**最新一次**判定；pass 的含义是「这项检查通过」，不是「游戏没问题」。",
      "repro-replay / repro-minimize / matrix 不参与比较：它们 pass 表示复现成功或结果稳定，反过来不代表缺陷已修复。",
      "构建变了仍然比较（发版回归正是要看这个），只标 buildChanged=true；规则版本 / 契约 / 范围变了则判不可比。",
      "not-run 只说明这一侧语料里没有该检查面，不说明它通过；unverifiable 说明有一侧判不出状态。",
      "identity 为空的运行（认不出属于哪个项目）不参与比较，也不计入任何一侧。",
    ],
  };
}

/** 读一份既有账本当基线；版本不符就拒绝，不拿旧口径硬比。 */
export async function readLedgerFile(file: string): Promise<DashboardLedger> {
  const data = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  if (data.tool !== "PlayRaanger" || !Array.isArray(data.runs)) throw new Error("DASHBOARD_BASELINE_INVALID");
  if (data.version !== "2") throw new Error("DASHBOARD_BASELINE_OUTDATED");
  return data as unknown as DashboardLedger;
}

async function checkSidecars(used: readonly ReaderEntry[]): Promise<IntegrityEntry[]> {
  const entries: IntegrityEntry[] = [];
  for (const item of used) {
    // 项目里的既有约定是「去掉 .json 再加 .sha256」（report.sha256 / ledger.sha256）；
    // 也接受 <file>.sha256，避免只认一种写法。
    const candidates = item.file.endsWith(".json")
      ? [item.file.replace(/\.json$/, ".sha256"), `${item.file}.sha256`]
      : [`${item.file}.sha256`];
    let expected: string | null = null;
    for (const name of candidates) {
      try {
        const text = await readFile(join(item.dir, name), "utf8");
        expected = text.match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase() ?? null;
        break;
      } catch {
        continue;
      }
    }
    entries.push({
      runId: item.runId, file: item.file,
      checked: expected !== null,
      ok: expected === null || expected === item.sha256,
      expected, actual: item.sha256,
    });
  }
  entries.sort((a, b) => `${a.runId}/${a.file}`.localeCompare(`${b.runId}/${b.file}`));
  return entries;
}

function degradeOnIntegrity(card: Card, failed: ReadonlySet<string>): Card {
  const bad = card.metrics.some(entry => entry.pedigree !== null && failed.has(`${entry.pedigree.runId}/${entry.pedigree.file}`));
  if (!bad) return card;
  return {
    ...card,
    status: "unknown",
    note: [card.note, "证据校验失败：sidecar 的 sha256 与文件字节不符，本卡结论不可用。"].filter(Boolean).join(" · "),
  };
}

/** L1：从 runs/ 计算账本。所有数字在这里产生，HTML 只渲染。 */
export async function buildLedger(
  root: string, runsDir?: string,
  options: { limit?: number; now?: string; project?: string; build?: string; baseline?: DashboardLedger | null; baselineSource?: string } = {},
): Promise<DashboardLedger> {
  const limit = options.limit ?? 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error("DASHBOARD_LIMIT_INVALID");
  const project = options.project && options.project.trim() !== "" ? options.project.trim() : null;
  const build = options.build && options.build.trim() !== "" ? options.build.trim() : null;

  const { items, scanned, ignored, filteredOut, unidentified } = await scanRuns(root, runsDir, limit, { project, build });
  const records = items.map(item => item.record);
  const reader = makeReader();

  const coverage = latest(items, "coverage");
  const asset = latest(items, "asset-truth");
  const impact = latest(items, "impact");
  const diff = latest(items, "preflight-diff");
  const reflect = latest(items, "reflect");
  const cards: Card[] = [
    coverage ? await coverageCard(coverage, reader)
      : missingCard("coverage", "覆盖率账本", "没有任何 coverage 运行；先 coverage --scope <json> --inputs <run-dir|file,...>。"),
    asset ? await assetCard(asset, reader)
      : missingCard("asset-truth", "资产真值", "没有任何 asset-truth 运行；先 asset-truth --contract <json>。"),
    impact ? await impactCard(impact, reader)
      : missingCard("impact", "影响图 / TIA", "没有任何 impact 运行；先 impact --scope <json> --files <a.ts,...>。"),
    diff ? await diffCard(diff, reader)
      : missingCard("preflight-diff", "增量看板", "没有任何 preflight-diff 运行；先做两次体检再对比。"),
    reflect ? await reflectCard(reflect, reader)
      : missingCard("reflect", "反思 / 回归", "没有任何 reflect 运行；先 reflect --case <dir> [--baseline <dir>]。"),
  ];

  const funnel = await funnelCard(root, items, { project, build });
  const trends = await perfTrends(items, reader);
  const annotations = await collectAnnotations(items, reader);

  const used = reader.used();
  const integrityEntries = await checkSidecars(used);
  const failed = new Set(integrityEntries.filter(entry => !entry.ok).map(entry => `${entry.runId}/${entry.file}`));
  const checked = integrityEntries.filter(entry => entry.checked).length;
  const gradedCards = cards.map(card => degradeOnIntegrity(card, failed));

  let counts: Record<RunStatus, number> | null = null;
  const kindMap = new Map<string, { total: number; fail: number; unknown: number }>();
  if (records.length > 0) {
    counts = { pass: 0, fail: 0, unknown: 0, info: 0 };
    for (const record of records) {
      counts[record.status] += 1;
      const entry = kindMap.get(record.kind) ?? { total: 0, fail: 0, unknown: 0 };
      entry.total += 1;
      if (record.status === "fail") entry.fail += 1;
      if (record.status === "unknown") entry.unknown += 1;
      kindMap.set(record.kind, entry);
    }
  }

  const builds = groupBuilds(records);
  const defects = await defectChains(root, records, { project, build });
  const baseline = options.baseline
    ? compareLedgers({ runs: records, filters: { project, build } }, options.baseline, options.baselineSource ?? "未提供路径")
    : null;

  return {
    version: "2",
    tool: "PlayRaanger",
    generatedAt: options.now ?? new Date().toISOString(),
    rules: DASHBOARD_RULES,
    corpus: {
      runsDir: runsDir && runsDir.trim() !== "" ? runsDir : DEFAULT_RUNS_DIR,
      scanned,
      ignored,
      filteredOut,
      unidentified,
      collected: records.length,
      limit,
      sample: records.slice(0, 100).map(record => record.id),
    },
    filters: { project, build },
    counts,
    byKind: [...kindMap.entries()]
      .map(([kind, value]) => ({ kind, ...value }))
      .sort((a, b) => b.total - a.total),
    builds,
    defects,
    cards: gradedCards,
    funnel,
    trends,
    annotations,
    integrity: { checked, failed: failed.size, entries: integrityEntries },
    baseline,
    runs: records,
    notes: [
      "L0 证据层：runs/<id>/ 只由执行器写；L1 账本是本文件（ledger.json），由 L0 计算、可重算；L2 只渲染 L1。",
      "本页数字全部来自 ledger.json；改 HTML 不会改账本，重跑 dashboard 会按当前 runs/ 重算。",
      `扫描 ${scanned} 个目录，忽略 ${ignored} 个看板自身产物，收集 ${records.length} 个（limit=${limit}）；超出 limit 的目录不计入 collected。`,
      project || build
        ? `过滤条件：project=${project ?? "未提供"} build=${build ?? "未提供"}；明确排除 ${filteredOut} 个，认不出身份因而无法判断归属的 ${unidentified} 个（两者都不计入 collected，也不当作 0）。`
        : `身份未识别的运行 ${unidentified} 个：它们仍计入 collected，但不参与项目/构建分组与基线比较。`,
      "身份只从已落盘产物读（build_info.json / manifest.json / repro.json / verdict.json / result.json / report.json / ledger.json 等）；读不到写 null，不拿目录名当项目名。",
      "证据文件 ≤256KB 才计算 sha256；大文件只记字节数，不进入 pedigree。",
      "模型文字不进入图表：只有产物显式提供 modelNote / modelSummary 字段时才作为附注展示，并标注「模型观点，非证据」。",
    ],
  };
}

const escapeHtml = (value: string): string => value
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const na = '<span class="na">未提供</span>';

function fmtValue(value: number | string | null, unit: string | null): string {
  if (value === null) return na;
  return `${escapeHtml(String(value))}${unit ? escapeHtml(unit) : ""}`;
}

function renderPedigree(pedigree: Pedigree | null): string {
  if (pedigree === null) return '<span class="na">聚合：见口径与样本</span>';
  return `<details><summary>来源</summary><span class="mono small">${escapeHtml(pedigree.runId)} · ${escapeHtml(pedigree.file)} · ${escapeHtml(pedigree.field)} · sha256 ${escapeHtml(pedigree.sha256 ?? "未哈希")}</span></details>`;
}

function renderMetric(row: Metric): string {
  return `<tr><td>${escapeHtml(row.label)}</td><td class="v">${fmtValue(row.value, row.unit)}</td>
<td class="small">${row.detail ? escapeHtml(row.detail) : "—"}</td><td>${renderPedigree(row.pedigree)}</td></tr>`;
}

const STATUS_LABELS: Record<CardStatus, string> = {
  ok: "达标", attention: "需注意", blocked: "阻断", unknown: "查不了", empty: "未提供",
};

function renderCard(card: Card): string {
  const rows = card.metrics.map(renderMetric).join("\n");
  const meta = [
    card.formula ? `<div class="meta"><b>口径</b>：${escapeHtml(card.formula)}</div>` : "",
    card.sample.length > 0 ? `<div class="meta"><b>样本</b>：<span class="mono small">${card.sample.map(escapeHtml).join(", ")}</span></div>` : "",
    card.note ? `<div class="meta">${escapeHtml(card.note)}</div>` : "",
  ].join("");
  return `<article class="card">
<header><h3>${escapeHtml(card.title)}</h3><span class="b ${card.status}">${STATUS_LABELS[card.status]}</span></header>
<p class="conclusion">${escapeHtml(card.conclusion)}</p>
${rows ? `<table><thead><tr><th>指标</th><th>值</th><th>说明</th><th>来源 / pedigree</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="na">本卡数据：未提供（原因见上）</p>`}
${meta}</article>`;
}

function renderTrendSvg(trend: Trend): string {
  const valid = trend.points.filter(point => point.value !== null);
  if (!trend.comparable || trend.min === null || trend.max === null || valid.length < 2) return "";
  const width = 640;
  const height = 180;
  const pad = 28;
  const min = trend.min;
  const max = trend.max;
  const span = max - min || 1;
  const coords = valid.map((point, index) => {
    const x = pad + (index * (width - pad * 2)) / (valid.length - 1);
    const y = height - pad - (((point.value as number) - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(trend.label)} ${escapeHtml(trend.metric)} 趋势">
<rect x="0" y="0" width="${width}" height="${height}" fill="none" stroke="#262c35"/>
<polyline fill="none" stroke="#58a6ff" stroke-width="2" points="${coords}"/>
<text x="${pad}" y="${height - 8}" fill="#93a1b1" font-size="11">${escapeHtml(String(min))}–${escapeHtml(String(max))}${escapeHtml(trend.unit)} · ${valid.length} 点</text>
</svg>`;
}

function renderTrend(trend: Trend): string {
  const points = trend.points.map(point => `<tr><td class="mono small">${escapeHtml(point.runId)}</td>
<td>${fmtValue(point.value, trend.unit)}</td><td class="small">${point.note ? escapeHtml(point.note) : "—"}</td>
<td class="mono small">${escapeHtml(point.sha256 ? point.sha256.slice(0, 12) + "…" : "未哈希")}</td></tr>`).join("");
  const gate = trend.comparable
    ? renderTrendSvg(trend)
    : `<p class="na">不可比：${escapeHtml(trend.reason ?? "样本不足")}（按纪律不画趋势）</p>`;
  return `<div class="trend"><h4>${escapeHtml(trend.label)} · ${escapeHtml(trend.metric)}</h4>
${gate}
<table><thead><tr><th>Run</th><th>值</th><th>说明</th><th>sha256</th></tr></thead><tbody>${points}</tbody></table>
<div class="meta"><b>口径</b>：${escapeHtml(trend.formula)}</div></div>`;
}

/** L2：只渲染 L1，不读 runs/，不计算新指标。 */
const shortHash = (value: string | null): string | null => value === null ? null : `${value.slice(0, 12)}…`;
const cell = (value: string | null): string => value === null || value.trim() === "" ? na : escapeHtml(value);

const REACH_LABELS: Record<DefectChain["reach"], string> = {
  captured: "已录制", replayed: "已重放", minimized: "已最小化", promoted: "已固化",
};
const REACH_CLASS: Record<DefectChain["reach"], string> = {
  captured: "unknown", replayed: "info", minimized: "attention", promoted: "pass",
};
const TRANSITION_LABELS: Record<Transition, string> = {
  regression: "回归", fixed: "修复", unchanged: "无变化",
  "not-run": "有一侧没跑", unverifiable: "判不出", incomparable: "不可比",
};
const TRANSITION_CLASS: Record<Transition, string> = {
  regression: "fail", fixed: "pass", unchanged: "info",
  "not-run": "empty", unverifiable: "unknown", incomparable: "attention",
};

function renderBuilds(groups: readonly BuildGroup[]): string {
  if (groups.length === 0) {
    return `<p class="na">未提供：没有任何运行能读出项目/构建身份，不做分组（不拿目录名顶替）。</p>`;
  }
  const rows = groups.map(group => `<tr>
<td class="mono small">${group.identified ? cell(group.projectId) : `<span class="na">认不出身份</span>`}</td>
<td class="mono small">${cell(shortHash(group.buildHash))}</td>
<td class="mono small">${cell(group.commit)}</td>
<td class="small">${cell(group.platform)}</td>
<td class="mono small">${cell(group.ruleVersion)}</td>
<td class="v">${group.runs}</td>
<td class="v">${group.pass} / ${group.fail} / ${group.unknown} / ${group.info}</td>
<td class="mono small">${cell(group.latestAt ? group.latestAt.replace("T", " ").slice(0, 19) : null)}</td>
<td><details><summary>${group.sample.length} 样本</summary><ul>${group.sample.map(id => `<li class="mono small">${escapeHtml(id)}</li>`).join("")}</ul></details></td></tr>`).join("\n");
  return `<table><thead><tr><th>项目</th><th>构建哈希</th><th>commit</th><th>平台</th><th>规则版本</th><th>运行</th><th>pass/fail/unknown/info</th><th>最新</th><th>样本</th></tr></thead><tbody>
${rows}</tbody></table>`;
}

function renderDefects(chains: readonly DefectChain[]): string {
  if (chains.length === 0) {
    return `<p class="na">未提供：runs/ 与固化注册表里都没有 reproId，没有可贯通的缺陷链。</p>`;
  }
  const rows = chains.map(chain => `<tr>
<td class="mono small">${escapeHtml(chain.reproId)}</td>
<td class="small">${cell(chain.projectId)}</td>
<td class="small">${cell(chain.platform)}</td>
<td class="small">${chain.ruleIds.length > 0 ? escapeHtml(chain.ruleIds.join(", ")) : na}</td>
<td><span class="b ${REACH_CLASS[chain.reach]}">${REACH_LABELS[chain.reach]}</span></td>
<td>${chain.runs.length > 0
    ? chain.runs.map(run => `<div class="mono small">${escapeHtml(run.runId)} · ${escapeHtml(run.kind)} · <span class="b ${run.status}">${run.status}</span></div>`).join("")
    : `<span class="na">runs/ 里已无记录</span>`}</td>
<td class="mono small">${cell(chain.minimizedTo)}</td>
<td>${chain.promoted === null ? na : chain.promoted ? "已固化" : "未固化"}</td>
<td class="small">${escapeHtml(chain.note)}</td></tr>`).join("\n");
  return `<table><thead><tr><th>reproId</th><th>项目</th><th>平台</th><th>规则</th><th>走到哪步</th><th>链上运行</th><th>最小化为</th><th>固化</th><th>说明</th></tr></thead><tbody>
${rows}</tbody></table>`;
}

function renderBaseline(baseline: BaselineComparison | null): string {
  if (baseline === null) {
    return `<p class="na">未提供：本次没有传 --baseline，不做「改了什么」的结论。没有基线就没有回归/修复一说。</p>`;
  }
  const summary = `<div class="small">基线账本 <span class="mono">${escapeHtml(baseline.source)}</span>（生成于 ${escapeHtml(baseline.generatedAt ?? "未提供")}）· 可比 ${baseline.comparable} · 不可比 ${baseline.incomparable} · <b class="b fail">回归 ${baseline.regression}</b> · <b class="b pass">修复 ${baseline.fixed}</b> · 无变化 ${baseline.unchanged} · 有一侧没跑 ${baseline.notRun} · 判不出 ${baseline.unverifiable}</div>`;
  if (baseline.transitions.length === 0) {
    return `${summary}<p class="na">未提供：两侧都没有带项目身份的基线检查面运行，没有可比较的对象。</p>`;
  }
  const rows = baseline.transitions.map(item => `<tr>
<td class="mono small">${escapeHtml(item.surface)}</td>
<td>${item.from === null ? na : `<span class="b ${item.from.status}">${item.from.status}</span><div class="mono small">${escapeHtml(item.from.runId)}</div>`}</td>
<td>${item.to === null ? na : `<span class="b ${item.to.status}">${item.to.status}</span><div class="mono small">${escapeHtml(item.to.runId)}</div>`}</td>
<td><span class="b ${TRANSITION_CLASS[item.transition]}">${TRANSITION_LABELS[item.transition]}</span></td>
<td class="small">${item.buildChanged === null ? "构建变化未知" : item.buildChanged ? "构建已变" : "构建未变"}</td>
<td class="small">${escapeHtml(item.reason ?? "口径一致，按两侧各自最新一次判定比较。")}</td></tr>`).join("\n");
  const notes = baseline.notes.map(note => `<li>${escapeHtml(note)}</li>`).join("");
  return `${summary}
<table><thead><tr><th>检查面（项目/类型）</th><th>基线</th><th>本次</th><th>结论</th><th>构建</th><th>原因</th></tr></thead><tbody>
${rows}</tbody></table>
<div class="small"><b>比较口径</b><ul>${notes}</ul></div>`;
}

export function renderDashboard(ledger: DashboardLedger): string {
  const data = JSON.stringify(ledger).replace(/</g, "\\u003c");
  const statuses: RunStatus[] = ["pass", "fail", "unknown", "info"];
  const kpis = ledger.counts === null
    ? statuses.map(status => `<div class="kpi ${status}"><div class="n na">未提供</div><div class="l">${status}</div></div>`).join("")
    : statuses.map(status => `<div class="kpi ${status}"><div class="n">${ledger.counts![status]}</div><div class="l">${status}</div></div>`).join("");

  const kindRows = ledger.byKind.map(entry => `<tr><td>${escapeHtml(entry.kind)}</td><td>${entry.total}</td><td>${entry.fail}</td><td>${entry.unknown}</td></tr>`).join("");
  const cards = ledger.cards.map(renderCard).join("\n");
  const funnel = renderCard(ledger.funnel);
  const trends = ledger.trends.length > 0
    ? ledger.trends.map(renderTrend).join("\n")
    : `<p class="na">未提供：没有任何 perf-gate 运行，不画趋势。</p>`;
  const annotations = ledger.annotations.length > 0
    ? ledger.annotations.map(item => `<li><span class="b attention">${MODEL_VIEW_DISCLAIMER}</span>
<span class="mono small">${escapeHtml(item.runId)} · ${escapeHtml(item.file)} · ${escapeHtml(item.field)} · sha256 ${escapeHtml(item.sha256 ? item.sha256.slice(0, 12) + "…" : "未哈希")}</span>
<div>${escapeHtml(item.text)}</div></li>`).join("")
    : `<li class="na">未提供：产物里没有 modelNote / modelSummary 字段；模型文字不进入图表。</li>`;

  const integrityRows = ledger.integrity.entries.map(entry => `<tr><td class="mono small">${escapeHtml(entry.runId)}</td>
<td class="mono small">${escapeHtml(entry.file)}</td><td>${entry.checked ? (entry.ok ? "一致" : "不符") : "无 sidecar"}</td>
<td class="mono small">${escapeHtml(entry.actual ? entry.actual.slice(0, 12) + "…" : "—")}</td></tr>`).join("");

  const runRows = ledger.runs.map(record => {
    const label = identityLabel(record.identity);
    return `<tr data-kind="${escapeHtml(record.kind)}" data-status="${record.status}" data-project="${escapeHtml(record.identity.projectId ?? "")}">
<td class="mono">${escapeHtml(record.id)}</td>
<td>${escapeHtml(record.kind)}</td>
<td><span class="b ${record.status}">${record.status}</span></td>
<td class="mono small">${label === null ? "认不出身份" : escapeHtml(label)}</td>
<td>${escapeHtml(record.summary)}</td>
<td class="small">${escapeHtml(record.statusSource ?? "未判定")}</td>
<td class="mono small">${escapeHtml(record.at.replace("T", " ").slice(0, 19))}</td>
<td><details><summary>${record.evidence.length} 文件</summary><ul>${
    record.evidence.map(file => `<li class="mono small">${escapeHtml(file.name)} · ${file.bytes}B · ${file.sha256 ? escapeHtml(file.sha256.slice(0, 12)) + "…" : "未哈希"}</li>`).join("")
  }</ul></details></td></tr>`;
  }).join("\n");

  const filters = ledger.filters;
  const filtering = (filters.project ?? "").trim() !== "" || (filters.build ?? "").trim() !== "";
  const filterLine = filtering
    ? `过滤：project=${escapeHtml(filters.project ?? "未提供")} build=${escapeHtml(filters.build ?? "未提供")} · 明确排除 ${ledger.corpus.filteredOut} 个 · 认不出身份无法判断归属 ${ledger.corpus.unidentified} 个（两者都不计入 collected）`
    : `未过滤（全量）· 认不出身份 ${ledger.corpus.unidentified} 个：仍计入 collected，但不参与项目/构建分组与基线比较`;

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PlayRanger 看板</title>
<style>
:root{--bg:#0f1216;--panel:#171b21;--line:#262c35;--text:#e6ebf2;--muted:#93a1b1;--pass:#3fb950;--fail:#f85149;--unknown:#d29922;--info:#58a6ff;--attention:#d29922;--blocked:#f85149;--empty:#6e7681}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif}
header.page{padding:20px 24px;border-bottom:1px solid var(--line)}
h1{margin:0 0 4px;font-size:18px}
h3{margin:0;font-size:15px}
h4{margin:18px 0 8px;font-size:13px;color:var(--muted);font-weight:500}
.mono{font-family:ui-monospace,Consolas,monospace}
.small{font-size:12px;color:var(--muted)}
.na{color:#8b949e;font-style:italic}
.kpis{display:flex;gap:12px;padding:16px 24px;flex-wrap:wrap}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 18px;min-width:110px}
.kpi .n{font-size:24px;font-weight:600}
.kpi.pass .n{color:var(--pass)}.kpi.fail .n{color:var(--fail)}.kpi.unknown .n{color:var(--unknown)}.kpi.info .n{color:var(--info)}
.kpi .l{color:var(--muted);font-size:12px}
section{padding:0 24px 24px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(440px,1fr));gap:14px;padding:0 24px 24px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.card header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.conclusion{margin:8px 0 10px;color:var(--text)}
.meta{color:var(--muted);font-size:12px;margin-top:8px}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
.card table{background:transparent;border:none}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:500;font-size:12px}
tr:last-child td{border-bottom:none}
td.v{font-weight:600;white-space:nowrap}
.b{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid}
.b.pass,.b.ok{color:var(--pass);border-color:var(--pass)}
.b.fail,.b.blocked{color:var(--fail);border-color:var(--fail)}
.b.unknown{color:var(--unknown);border-color:var(--unknown)}
.b.info{color:var(--info);border-color:var(--info)}
.b.attention{color:var(--attention);border-color:var(--attention)}
.b.empty{color:var(--empty);border-color:var(--empty)}
details summary{cursor:pointer;color:var(--muted)}
ul{margin:6px 0 0 16px;padding:0}
.notes{padding:0 24px 32px;color:var(--muted);font-size:12px}
.notes li{margin:2px 0}
.filters{display:flex;gap:8px;padding:0 0 12px;flex-wrap:wrap}
input,select{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 10px}
.trend{margin-bottom:20px}
svg{max-width:100%;height:auto;background:var(--panel);border:1px solid var(--line);border-radius:10px}
</style></head><body>
<header class="page"><h1>PlayRanger 看板</h1>
<div class="small">生成于 ${escapeHtml(ledger.generatedAt)} · 共 ${ledger.corpus.collected} 个运行（扫描 ${ledger.corpus.scanned} 个目录 · 忽略 ${ledger.corpus.ignored} 个看板自身产物 · limit ${ledger.corpus.limit}）· L2 只渲染 L1 账本，视图层不产生新事实</div>
<div class="small">${filterLine}</div></header>
<div class="kpis">${kpis}</div>

<section><h3>基线对比（改了什么）</h3>
<div class="small">只比同一项目、同一检查面的最新一次判定；口径变了就写不可比，不硬给回归/修复结论。</div>
${renderBaseline(ledger.baseline)}</section>

<section><h3>核心卡片</h3><div class="small">覆盖率 / 资产真值 / 影响面 / 增量：数字带 runId + 字段路径 + sha256；缺数据写「未提供」。</div></section>
<div class="cards">${cards}</div>

<section><h3>缺陷漏斗</h3><div class="small">发现 → 重放 → 最小化 → 固化；每一步给计数与样本，不推断原因。</div></section>
<div class="cards">${funnel}</div>

<section><h3>构建分组（同一个构建的运行放一起）</h3>
<div class="small">身份来自产物字段（build_info / manifest / repro / report），不是目录名；读不到就写「未提供」。认不出构建身份的运行单独成组排在最后，不并进任何项目，也不悄悄丢掉。</div>
${renderBuilds(ledger.builds)}</section>

<section><h3>缺陷链（同一个 reproId 贯通到哪一步）</h3>
<div class="small">录制 → 重放 → 最小化 → 固化。这张表说的是「证据链走到哪」，不是「缺陷修好了没」——修复要看基线对比。</div>
${renderDefects(ledger.defects)}</section>

<section><h3>性能趋势</h3><div class="small">只有同一 label 且 ≥2 个有效样本才画线；否则只列原始点。</div>
${trends}</section>

<section><h3>附注</h3>
<ul class="annotations">${annotations}</ul></section>

<section><h3>证据完整性</h3>
<div class="small">已校验 ${ledger.integrity.checked} 个 sidecar，失败 ${ledger.integrity.failed} 个（哈希不符的卡片会降级为「查不了」）。</div>
${integrityRows ? `<table><thead><tr><th>Run</th><th>文件</th><th>sidecar</th><th>实际 sha256</th></tr></thead><tbody>${integrityRows}</tbody></table>` : `<p class="na">未提供：没有可校验的 JSON 产物。</p>`}</section>

<section><h3>按类型</h3>
${kindRows ? `<table><thead><tr><th>类型</th><th>总数</th><th>失败</th><th>查不了</th></tr></thead><tbody>${kindRows}</tbody></table>` : `<p class="na">未提供：没有可识别的运行目录。</p>`}</section>

<section><h3>运行明细</h3>
<div class="filters"><input id="q" placeholder="按 id 过滤"><select id="f"><option value="">全部状态</option><option>pass</option><option>fail</option><option>unknown</option><option>info</option></select><select id="p"><option value="">全部项目</option>${
    [...new Set(ledger.runs.map(record => record.identity.projectId).filter((value): value is string => value !== null))].sort()
      .map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join("")
  }</select></div>
<table id="runs"><thead><tr><th>Run</th><th>类型</th><th>状态</th><th>身份</th><th>摘要</th><th>状态来源</th><th>时间</th><th>证据</th></tr></thead><tbody>
${runRows}
</tbody></table></section>

<div class="notes"><b>反幻觉五条</b><ul>${ledger.rules.map(rule => `<li>${escapeHtml(rule)}</li>`).join("")}</ul>
<b>账本说明</b><ul>${ledger.notes.map(note => `<li>${escapeHtml(note)}</li>`).join("")}</ul></div>
<script id="ledger" type="application/json">${data}</script>
<script>
const q=document.getElementById('q'),f=document.getElementById('f'),p=document.getElementById('p');
function apply(){const t=q.value.toLowerCase(),s=f.value,pr=p.value;
document.querySelectorAll('#runs tbody tr').forEach(tr=>{const okId=tr.children[0].textContent.toLowerCase().includes(t);const okS=!s||tr.dataset.status===s;const okP=!pr||tr.dataset.project===pr;tr.style.display=okId&&okS&&okP?'':'none';});}
q.addEventListener('input',apply);f.addEventListener('change',apply);p.addEventListener('change',apply);
</script>
</body></html>`;
}

export interface DashboardResult {
  directory: string;
  file: string;
  ledgerFile: string;
  ledgerSha256: string;
  total: number;
  counts: Record<RunStatus, number> | null;
  filters: { project: string | null; build: string | null };
  filteredOut: number;
  unidentified: number;
  builds: { projectId: string | null; buildHash: string | null; commit: string | null; platform: string | null; ruleVersion: string | null; runs: number; fail: number }[];
  defects: { reproId: string; reach: DefectChain["reach"]; promoted: boolean | null; runs: number }[];
  baseline: {
    source: string;
    regression: number;
    fixed: number;
    unchanged: number;
    incomparable: number;
    notRun: number;
    unverifiable: number;
  } | null;
  cards: { id: string; status: CardStatus }[];
  funnel: { status: CardStatus; conclusion: string };
  trends: { id: string; comparable: boolean }[];
  integrity: { checked: number; failed: number };
}

/**
 * `--baseline` 既接受账本文件（…/ledger.json），也接受看板目录（自动补 ledger.json）；
 * 读不到就抛错，不静默降级成「没有基线」。
 */
async function loadBaseline(requested: string | undefined): Promise<{ ledger: DashboardLedger | null; source: string | null }> {
  if (requested === undefined || requested.trim() === "") return { ledger: null, source: null };
  const candidate = requested.endsWith(".json") ? requested : join(requested, "ledger.json");
  return { ledger: await readLedgerFile(candidate), source: candidate };
}

/**
 * 写出三件套：`index.html`（L2）、`ledger.json`（L1）、`ledger.sha256`（账本哈希）。
 * `--out` 指定 HTML 路径时，账本写在同一个目录（不写到无关位置）。
 */
export async function runDashboard(
  root: string,
  runsDir?: string,
  options: { limit?: number; out?: string; project?: string; build?: string; baseline?: string } = {},
): Promise<DashboardResult> {
  const { ledger: baseline, source: baselineSource } = await loadBaseline(options.baseline);
  const ledger = await buildLedger(root, runsDir, {
    limit: options.limit,
    project: options.project,
    build: options.build,
    baseline,
    baselineSource: baselineSource ?? undefined,
  });
  const directory = options.out ? dirname(options.out) : join(runsRoot(root, runsDir), `dashboard-${Date.now()}`);
  const file = options.out ?? join(directory, "index.html");
  const ledgerFile = join(directory, "ledger.json");
  const ledgerText = JSON.stringify(ledger, null, 2);
  const ledgerSha256 = createHash("sha256").update(ledgerText).digest("hex");
  await mkdir(directory, { recursive: true });
  await writeFile(ledgerFile, ledgerText);
  await writeFile(join(directory, "ledger.sha256"), `${ledgerSha256}\n`);
  await writeFile(file, renderDashboard(ledger));
  return {
    directory, file, ledgerFile, ledgerSha256,
    total: ledger.corpus.collected,
    counts: ledger.counts,
    filters: ledger.filters,
    filteredOut: ledger.corpus.filteredOut,
    unidentified: ledger.corpus.unidentified,
    builds: ledger.builds.map(group => ({
      projectId: group.projectId, buildHash: group.buildHash, commit: group.commit,
      platform: group.platform, ruleVersion: group.ruleVersion, runs: group.runs, fail: group.fail,
    })),
    defects: ledger.defects.map(chain => ({
      reproId: chain.reproId, reach: chain.reach, promoted: chain.promoted, runs: chain.runs.length,
    })),
    baseline: ledger.baseline === null ? null : {
      source: ledger.baseline.source,
      regression: ledger.baseline.regression,
      fixed: ledger.baseline.fixed,
      unchanged: ledger.baseline.unchanged,
      incomparable: ledger.baseline.incomparable,
      notRun: ledger.baseline.notRun,
      unverifiable: ledger.baseline.unverifiable,
    },
    cards: ledger.cards.map(card => ({ id: card.id, status: card.status })),
    funnel: { status: ledger.funnel.status, conclusion: ledger.funnel.conclusion },
    trends: ledger.trends.map(trend => ({ id: trend.id, comparable: trend.comparable })),
    integrity: { checked: ledger.integrity.checked, failed: ledger.integrity.failed },
  };
}
