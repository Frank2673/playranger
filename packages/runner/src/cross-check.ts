import * as z from "zod";
import { CONTRACT_VIOLATIONS, type AssetTruthLedger } from "./asset-truth.ts";
import type { VisualReview } from "./visual-review.ts";

/**
 * X3 视觉互证（2026-11-10）。
 *
 * 一条视觉结论只有在**工具级证据独立支持**时才允许立项。理由是 VLM 的对象幻觉率
 * 在 POPE / CHAIR 这类基准上量到 30%–50%：它说「这里缺美术」，可能只是它没看见。
 *
 * 三值，与 C8 同一套诚实纪律：
 * - `FILED`      有工具级证据独立支持，可以立项（仍不是「确认缺陷」）。
 * - `UNVERIFIED` 佐证不了。**不得立项**，也不得写成「没问题」。
 * - `CONFLICT`   工具级证据与结论相反，两边并排展示，交人裁决。
 *
 * 佐证只认**显式键匹配**：结论必须点名 objectId，且该 id 要在工具证据的对象集合里。
 * 不做文本相似度、不做语义猜测、不用 bounds —— 没有 T2 屏幕接地，坐标不能当证据。
 */

export type ToolLane = "asset" | "assertion";

export interface ToolFact {
  lane: ToolLane;
  /** 与 C8 契约的 objectId 同源；`*` 表示全局事实，不归属单个对象。 */
  objectId: string;
  code: string;
  severity: "high" | "medium" | "low" | "info";
  location: string;
  observed: string;
}

const ClaimCategory = z.enum(["design-mismatch", "missing-asset", "layout", "interaction", "other"]);
type ClaimCategoryValue = z.infer<typeof ClaimCategory>;

/** 每类结论能被哪条道的哪些码佐证。表是显式的：不在表里就是佐证不了，不临时推断。 */
const SUPPORT: Readonly<Record<ClaimCategoryValue, { lanes: ToolLane[]; codes: string[] }>> = {
  "missing-asset": { lanes: ["asset"], codes: [...CONTRACT_VIOLATIONS, "DUPLICATE_TEXTURE_KEY"] },
  "design-mismatch": { lanes: ["asset", "assertion"],
    codes: ["PRIMITIVE_DECLARATION_MISMATCH", "ASSET_DEGRADED", "PATROL_ASSERTION_MISMATCH"] },
  // 布局结论需要 T2 屏幕接地才能被工具核实；接地道已停止，所以这里没有可佐证的道。
  layout: { lanes: [], codes: [] },
  interaction: { lanes: ["assertion"], codes: ["PATROL_ASSERTION_MISMATCH"] },
  other: { lanes: [], codes: [] },
};

/** 反过来：哪些码说明「工具核实过了，与这条结论相反」。 */
const CONTRADICT: Readonly<Record<ClaimCategoryValue, string[]>> = {
  "missing-asset": ["WIRED", "WIRED_WITH_PRIMITIVES", "PRIMITIVE_BY_DESIGN",
    "TEXT_ONLY_OK", "OPTIONAL_ABSENT", "OPTIONAL_PRESENT"],
  "design-mismatch": [], layout: [], interaction: [], other: [],
};

export const CrossCheckReasonSchema = z.enum([
  "CORROBORATED",
  "NO_TOOL_EVIDENCE_SUPPLIED",
  "EVIDENCE_TARGET_MISMATCH",
  "NO_SUBJECT_DECLARED",
  "OBJECT_NOT_IN_TOOL_EVIDENCE",
  "NO_TOOL_LANE_FOR_CATEGORY",
  "NO_CORROBORATING_FACT",
  "CONTRADICTED_BY_TOOL_EVIDENCE",
]);
export type CrossCheckReason = z.infer<typeof CrossCheckReasonSchema>;

export const CrossCheckVerdictSchema = z.enum(["FILED", "UNVERIFIED", "CONFLICT"]);
export type CrossCheckVerdict = z.infer<typeof CrossCheckVerdictSchema>;

export const CorroboratedClaimSchema = z.object({
  findingId: z.string().max(80),
  category: ClaimCategory,
  frameIds: z.array(z.string().max(80)).max(12),
  subjectIds: z.array(z.string().max(80)).max(8),
  verdict: CrossCheckVerdictSchema,
  reasons: z.array(CrossCheckReasonSchema).min(1).max(6),
  mayOpenIssue: z.boolean(),
  claim: z.object({
    observed: z.string().max(1000),
    expectedFromContract: z.string().max(1000),
    hypothesis: z.string().max(1000),
  }).strict(),
  /** 冲突时两边并排：模型说的与工具查到的都原样留着，不择一。 */
  supportingFacts: z.array(z.object({
    lane: z.enum(["asset", "assertion"]), objectId: z.string().max(80), code: z.string().max(120),
    location: z.string().max(240), observed: z.string().max(1000),
  }).strict()).max(20),
  contradictingFacts: z.array(z.object({
    lane: z.enum(["asset", "assertion"]), objectId: z.string().max(80), code: z.string().max(120),
    location: z.string().max(240), observed: z.string().max(1000),
  }).strict()).max(20),
  note: z.string().max(600),
}).strict();
export type CorroboratedClaim = z.infer<typeof CorroboratedClaimSchema>;

export const CrossCheckReportSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().max(80),
  createdAt: z.string().max(40),
  visionSource: z.object({ mode: z.string().max(40), model: z.string().max(120) }).strict(),
  toolEvidence: z.object({
    lanes: z.array(z.enum(["asset", "assertion"])).max(4),
    facts: z.number().int().min(0),
    knownObjectIds: z.array(z.string().max(80)).max(200),
    assetLedger: z.object({
      targetId: z.string().max(80), contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
      status: z.enum(["wired", "unverified", "issues-found"]),
    }).strict().nullable(),
  }).strict(),
  /** 接地道是否已停：停了就说明 bounds 一律不能当证据。 */
  groundingHalted: z.boolean(),
  claims: z.array(CorroboratedClaimSchema).max(20),
  summary: z.object({
    claims: z.number().int().min(0),
    filed: z.number().int().min(0),
    unverified: z.number().int().min(0),
    conflict: z.number().int().min(0),
  }).strict(),
  /** X3 只分类，不调模型；视觉结论本身来自上游 visual-review。 */
  modelCalled: z.literal(false),
  /** 视觉互证不确认缺陷：立项仍需人工复核。 */
  confirmedDefects: z.literal(0),
}).strict();
export type CrossCheckReport = z.infer<typeof CrossCheckReportSchema>;

/** C8 台账 → 工具级事实。行判定与异常条目都进证据池。 */
export function assetLedgerToFacts(ledger: AssetTruthLedger): ToolFact[] {
  const facts: ToolFact[] = ledger.rows.map(row => ({
    lane: "asset" as const,
    objectId: row.objectId,
    code: row.verdict,
    severity: row.contractViolated ? "high" as const : "info" as const,
    location: row.nearestCall ? `${row.nearestCall.file}:${row.nearestCall.line} ${row.nearestCall.call}()` : "",
    observed: row.conclusion,
  }));
  for (const finding of ledger.findings) {
    facts.push({ lane: "asset", objectId: finding.objectId, code: finding.code,
      severity: finding.severity, location: finding.location, observed: finding.observed });
  }
  return facts;
}

export interface CrossCheckOptions {
  /** 视觉结论所属项目；与证据的 targetId 不同即判不可佐证。 */
  targetId: string;
  visionSource: { mode: string; model: string };
  facts?: ToolFact[];
  ledger?: AssetTruthLedger | null;
}

export function crossCheckClaims(review: VisualReview, options: CrossCheckOptions): CrossCheckReport {
  const ledger = options.ledger ?? null;
  const facts = options.facts ?? (ledger ? assetLedgerToFacts(ledger) : []);
  const knownObjectIds = [...new Set(
    (ledger ? ledger.rows.map(row => row.objectId) : []).concat(
      facts.filter(fact => fact.objectId !== "*").map(fact => fact.objectId)),
  )];
  const lanes = [...new Set(facts.map(fact => fact.lane))];
  const targetMismatch = ledger !== null && ledger.targetId !== options.targetId;

  const claims: CorroboratedClaim[] = review.findings.map(finding => {
    const reasons: CrossCheckReason[] = [];
    const subjectIds = finding.subjectIds ?? [];
    const own = facts.filter(fact => subjectIds.includes(fact.objectId));
    const allowed = SUPPORT[finding.category];
    const supporting = own.filter(fact => allowed.lanes.includes(fact.lane) && allowed.codes.includes(fact.code));
    const contradicting = own.filter(fact => CONTRADICT[finding.category].includes(fact.code));

    if (facts.length === 0) reasons.push("NO_TOOL_EVIDENCE_SUPPLIED");
    if (targetMismatch) reasons.push("EVIDENCE_TARGET_MISMATCH");
    if (subjectIds.length === 0) reasons.push("NO_SUBJECT_DECLARED");
    else if (subjectIds.some(id => !knownObjectIds.includes(id))) reasons.push("OBJECT_NOT_IN_TOOL_EVIDENCE");
    if (allowed.lanes.length === 0) reasons.push("NO_TOOL_LANE_FOR_CATEGORY");

    let verdict: CrossCheckVerdict;
    if (reasons.length > 0) verdict = "UNVERIFIED";
    else if (contradicting.length > 0) { verdict = "CONFLICT"; reasons.push("CONTRADICTED_BY_TOOL_EVIDENCE"); }
    else if (supporting.length > 0) { verdict = "FILED"; reasons.push("CORROBORATED"); }
    else { verdict = "UNVERIFIED"; reasons.push("NO_CORROBORATING_FACT"); }

    return {
      findingId: finding.id, category: finding.category, frameIds: finding.frameIds, subjectIds,
      verdict, reasons, mayOpenIssue: verdict === "FILED",
      claim: {
        observed: finding.observed, expectedFromContract: finding.expectedFromContract,
        hypothesis: finding.hypothesis,
      },
      supportingFacts: supporting.slice(0, 20).map(pick),
      contradictingFacts: contradicting.slice(0, 20).map(pick),
      note: noteFor(verdict, finding.category, reasons),
    };
  });

  return CrossCheckReportSchema.parse({
    version: "0.1",
    targetId: options.targetId,
    createdAt: new Date().toISOString(),
    visionSource: options.visionSource,
    toolEvidence: {
      lanes, facts: facts.length, knownObjectIds: knownObjectIds.slice(0, 200),
      assetLedger: ledger ? { targetId: ledger.targetId, contractSha256: ledger.contractSha256, status: ledger.status } : null,
    },
    groundingHalted: ledger?.grounding.halted ?? true,
    claims,
    summary: {
      claims: claims.length,
      filed: claims.filter(claim => claim.verdict === "FILED").length,
      unverified: claims.filter(claim => claim.verdict === "UNVERIFIED").length,
      conflict: claims.filter(claim => claim.verdict === "CONFLICT").length,
    },
    modelCalled: false,
    confirmedDefects: 0,
  });
}

function pick(fact: ToolFact) {
  return { lane: fact.lane, objectId: fact.objectId, code: fact.code,
    location: fact.location, observed: fact.observed.slice(0, 1000) };
}

const REASON_TEXT: Readonly<Record<CrossCheckReason, string>> = {
  CORROBORATED: "有工具级证据独立支持这条结论。",
  NO_TOOL_EVIDENCE_SUPPLIED: "本次没有提供任何工具级证据；视觉结论无法被佐证。先跑 asset-truth 或 patrol。",
  EVIDENCE_TARGET_MISMATCH: "工具证据属于另一个项目；不能拿 A 项目的证据佐证 B 项目的画面。",
  NO_SUBJECT_DECLARED: "结论没有点名 objectId；工具不猜它说的是哪个对象。",
  OBJECT_NOT_IN_TOOL_EVIDENCE: "结论点名的对象不在工具证据的对象集合里 —— 可能是模型幻觉出来的对象。",
  NO_TOOL_LANE_FOR_CATEGORY: "这一类结论当前没有可佐证的工具道（布局类需要 T2 屏幕接地，接地道已停止）。",
  NO_CORROBORATING_FACT: "工具查过这个对象，但没有一条事实支持这条结论。",
  CONTRADICTED_BY_TOOL_EVIDENCE: "工具级证据与这条结论相反。",
};

function noteFor(verdict: CrossCheckVerdict, category: ClaimCategoryValue, reasons: CrossCheckReason[]): string {
  const why = reasons.map(reason => REASON_TEXT[reason]).join(" ");
  if (verdict === "CONFLICT" && category === "missing-asset" && reasons.includes("CONTRADICTED_BY_TOOL_EVIDENCE")) {
    return `${why} 若契约声明这里就是图元（primitive-by-design），那么「这是方块」是设计意图不是缺陷；`
      + "由人裁决，工具不代做美术决定。";
  }
  if (verdict === "UNVERIFIED") return `${why} 不立项，也不代表画面没问题。`;
  return `${why} 可以立项，但仍是待人工复核的候选，不是确认缺陷。`;
}

const VERDICT_LABEL: Readonly<Record<CrossCheckVerdict, string>> = {
  FILED: "可立项", UNVERIFIED: "佐证不了", CONFLICT: "与工具证据冲突",
};

export function crossCheckMarkdown(report: CrossCheckReport): string {
  const lines: string[] = [];
  lines.push("## 视觉互证（X3）：模型说的 × 工具查到的");
  lines.push("");
  lines.push(`- 视觉来源：${report.visionSource.mode} / ${report.visionSource.model}`);
  lines.push(`- 工具证据：${report.toolEvidence.facts} 条事实，道 ${report.toolEvidence.lanes.join("/") || "（无）"}`
    + `，已知对象 ${report.toolEvidence.knownObjectIds.length} 个`
    + (report.toolEvidence.assetLedger
      ? `；资产台账 ${report.toolEvidence.assetLedger.targetId}（${report.toolEvidence.assetLedger.status}）`
      : "；未提供资产台账"));
  lines.push(`- 接地道已停止：${report.groundingHalted} —— bounds 一律不作为证据，工具不从截图像素反推对象。`);
  lines.push(`- 结论：可立项 ${report.summary.filed} 条，佐证不了 ${report.summary.unverified} 条，冲突 ${report.summary.conflict} 条。`);
  lines.push("- X3 自身模型调用：0；确认缺陷数：0（立项仍需人工复核）。");
  lines.push("");
  if (report.claims.length === 0) {
    lines.push("本次视觉审查没有提出候选结论，所以没有需要互证的条目。");
    lines.push("");
    return lines.join("\n");
  }
  for (const claim of report.claims) {
    lines.push(`### ${claim.findingId} · ${claim.category} · ${VERDICT_LABEL[claim.verdict]}`);
    lines.push("");
    lines.push(`- 模型说：${claim.claim.observed}`);
    lines.push(`- 契约预期：${claim.claim.expectedFromContract}`);
    lines.push(`- 原因假设（模型给的，未确认）：${claim.claim.hypothesis}`);
    lines.push(`- 点名对象：${claim.subjectIds.map(id => `\`${id}\``).join(", ") || "（未点名）"}`
      + `；证据帧：${claim.frameIds.join(", ")}`);
    lines.push(`- 判定：${claim.verdict}；理由：${claim.reasons.map(reason => REASON_TEXT[reason]).join(" ")}`);
    if (claim.supportingFacts.length > 0) {
      lines.push("- 工具查到的（支持）：");
      for (const fact of claim.supportingFacts) {
        lines.push(`  - [${fact.lane}] \`${fact.objectId}\` ${fact.code}${fact.location ? ` @ ${fact.location}` : ""}`);
        lines.push(`    - ${fact.observed}`);
      }
    }
    if (claim.contradictingFacts.length > 0) {
      lines.push("- 工具查到的（相反，与上面并排，不择一）：");
      for (const fact of claim.contradictingFacts) {
        lines.push(`  - [${fact.lane}] \`${fact.objectId}\` ${fact.code}${fact.location ? ` @ ${fact.location}` : ""}`);
        lines.push(`    - ${fact.observed}`);
      }
    }
    lines.push(`- 处置：${claim.note}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** 一行摘要，CLI 非 --json 时打这句。 */
export function crossCheckSummaryLine(report: CrossCheckReport): string {
  return `视觉互证：${report.summary.claims} 条视觉结论 → 可立项 ${report.summary.filed}，`
    + `佐证不了 ${report.summary.unverified}，冲突 ${report.summary.conflict}；`
    + `工具证据 ${report.toolEvidence.facts} 条；X3 模型调用 0。`;
}
