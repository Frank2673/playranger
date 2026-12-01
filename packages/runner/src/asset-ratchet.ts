import * as z from "zod";
import {
  AssetVerdictSchema, CONTRACT_VIOLATIONS, UNVERIFIED_VERDICTS,
  type AssetLedgerRow, type AssetTruthLedger, type AssetVerdict,
} from "./asset-truth.ts";

/**
 * 债务棘轮：允许团队带着已知的资产欠债进场，但只允许「欠账变少」，不允许「悄悄变多」。
 *
 * 与普通抑制名单（`[SuppressMessage]` / ignore 文件）的区别，也是本模块的全部价值：
 * 1. 不可预先批准 —— 只认当前台账里真实存在的对象 + 判定；
 * 2. 不可覆盖「不知道」—— EXISTENCE_UNVERIFIED 永远不能进批准文件；
 * 3. 到期即失效 —— 单条最长 365 天；
 * 4. 判定形态一变就按新债算 —— 旧批准不继承；
 * 5. 契约一改，旧批准全废 —— 意图变了必须重新裁决；
 * 6. 工具只出草稿，不出批准 —— 草稿文件会被直接拒绝。
 */

/** 单条批准的最长有效期：到期必须重新裁决，不让欠债变成永久白名单。 */
export const APPROVAL_MAX_HORIZON_DAYS = 365;
export const APPROVAL_MIN_REASON_CHARS = 8;

export const ApprovalEntrySchema = z.object({
  objectId: z.string().regex(/^[\w.:-]{1,80}$/),
  verdict: AssetVerdictSchema,
  reason: z.string().min(APPROVAL_MIN_REASON_CHARS).max(400),
  owner: z.string().regex(/^[\w.:@-]{2,60}$/),
  expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** 签批准当时的证据位置；只用于提示「代码挪过」，不作为放行条件。 */
  evidenceLocation: z.string().max(240).default(""),
}).strict();
export type ApprovalEntry = z.infer<typeof ApprovalEntrySchema>;

export const AssetApprovalsSchema = z.object({
  version: z.literal("0.1"),
  status: z.literal("approved"),
  targetId: z.string().max(80),
  contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
  approvedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** 草稿里的说明可以留着，不参与判定。 */
  note: z.string().max(600).optional(),
  approvals: z.array(ApprovalEntrySchema).max(200),
}).strict();
export type AssetApprovals = z.infer<typeof AssetApprovalsSchema>;

export interface ApprovalDraft {
  version: "0.1";
  status: "draft";
  targetId: string;
  contractSha256: string;
  approvedOn: string;
  note: string;
  approvals: {
    objectId: string;
    verdict: AssetVerdict;
    evidenceLocation: string;
    reason: "";
    owner: "";
    expiresOn: "";
  }[];
}

export const RatchetStateSchema = z.enum([
  /** 批准在有效期内，且判定形态没变。 */
  "APPROVED",
  /** 契约违反，且没有批准覆盖。 */
  "NEW",
  /** 有批准，但判定形态变了 —— 按新债算。 */
  "CHANGED",
  /** 批准到期，欠债还在。 */
  "EXPIRED",
  /** 批准过的问题这次没了 —— 该删条目。 */
  "BURNED_DOWN",
  /** 查不了 —— 永远不可批准。 */
  "UNVERIFIED",
]);
export type RatchetState = z.infer<typeof RatchetStateSchema>;

const RatchetItemSchema = z.object({
  objectId: z.string().max(80),
  state: RatchetStateSchema,
  verdict: AssetVerdictSchema,
  approvedVerdict: AssetVerdictSchema.nullable(),
  expiresOn: z.string().max(10).nullable(),
  owner: z.string().max(60).nullable(),
  reason: z.string().max(400).nullable(),
  location: z.string().max(240).nullable(),
  evidenceMoved: z.boolean(),
  blocking: z.boolean(),
  note: z.string().min(1).max(400),
}).strict();
export type RatchetItem = z.infer<typeof RatchetItemSchema>;

export const RatchetReportSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().max(80),
  contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
  approvedOn: z.string().max(10),
  checkedOn: z.string().max(10),
  status: z.enum(["ratchet-holds", "ratchet-breached"]),
  counts: z.object({
    approved: z.number().int().min(0),
    newDebt: z.number().int().min(0),
    changed: z.number().int().min(0),
    expired: z.number().int().min(0),
    burnedDown: z.number().int().min(0),
    unverified: z.number().int().min(0),
    blocking: z.number().int().min(0),
  }).strict(),
  items: z.array(RatchetItemSchema).max(400),
  blocking: z.boolean(),
  modelCalled: z.literal(false),
  sourceModified: z.literal(false),
}).strict();
export type RatchetReport = z.infer<typeof RatchetReportSchema>;

/** 棘轮只读台账的这三样，不吞整个 ledger，方便单测构造。 */
export interface RatchetInput {
  targetId: string;
  contractSha256: string;
  rows: AssetTruthLedger["rows"];
}

export interface RatchetOptions {
  /** 测试注入用当地日期；默认取本机。 */
  today?: string;
}

export function localDay(now: Date = new Date()): string {
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

function dayNumber(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // 2026-02-31 这类「格式对、日子不存在」的日期会被 Date 滚到三月，必须挡掉。
  return new Date(ms).toISOString().slice(0, 10) === day ? Math.floor(ms / 86_400_000) : null;
}

/** 防占位符，不判断理由写得好不好。 */
const PLACEHOLDER_REASONS = new Set([
  "temporary", "temporarily", "placeholder", "later", "someday", "unknown", "none",
  "nothing", "asdf", "qwerty", "fixlater", "tobedone", "notime", "wip", "shrug",
]);

function isPlaceholderReason(reason: string): boolean {
  const flat = reason.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (PLACEHOLDER_REASONS.has(flat)) return true;
  return new Set(flat).size < 6;
}

function callLocation(row: AssetLedgerRow): string | null {
  return row.nearestCall
    ? `${row.nearestCall.file}:${row.nearestCall.line} ${row.nearestCall.call}()`
    : null;
}

function loadApprovals(raw: unknown, ledger: RatchetInput, today: string): { approvals: AssetApprovals; todayDay: number } {
  if (raw !== null && typeof raw === "object" && (raw as { status?: unknown }).status === "draft") {
    throw new Error("APPROVALS_DRAFT_NOT_ACCEPTED");
  }
  const parsed = AssetApprovalsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("APPROVALS_INVALID");
  const approvals = parsed.data;
  const todayDay = dayNumber(today);
  if (todayDay === null) throw new Error("APPROVALS_INVALID");
  const approvedDay = dayNumber(approvals.approvedOn);
  if (approvedDay === null) throw new Error("APPROVALS_INVALID");
  if (approvedDay > todayDay) throw new Error("APPROVALS_FUTURE");
  if (approvals.targetId !== ledger.targetId) throw new Error("APPROVALS_TARGET_MISMATCH");
  // 契约变了 = 人的意图变了；旧批准不能顺延到新意图上。
  if (approvals.contractSha256 !== ledger.contractSha256) throw new Error("APPROVALS_CONTRACT_MISMATCH");

  const objectIds = new Set(ledger.rows.map(row => row.objectId));
  const seen = new Set<string>();
  for (const entry of approvals.approvals) {
    if (seen.has(entry.objectId)) throw new Error("APPROVALS_DUPLICATE");
    seen.add(entry.objectId);
    if (!objectIds.has(entry.objectId)) throw new Error("APPROVAL_OBJECT_UNKNOWN");
    if (UNVERIFIED_VERDICTS.includes(entry.verdict)) throw new Error("APPROVAL_CANNOT_COVER_UNVERIFIED");
    if (!CONTRACT_VIOLATIONS.includes(entry.verdict)) throw new Error("APPROVAL_NOT_A_DEBT");
    const expires = dayNumber(entry.expiresOn);
    if (expires === null) throw new Error("APPROVAL_EXPIRY_INVALID");
    if (expires <= approvedDay) throw new Error("APPROVAL_EXPIRY_INVALID");
    if (expires - approvedDay > APPROVAL_MAX_HORIZON_DAYS) throw new Error("APPROVAL_HORIZON_TOO_LONG");
    if (isPlaceholderReason(entry.reason)) throw new Error("APPROVAL_REASON_PLACEHOLDER");
  }
  return { approvals, todayDay };
}

export function checkRatchet(ledger: RatchetInput, rawApprovals: unknown, options: RatchetOptions = {}): RatchetReport {
  const today = options.today ?? localDay();
  const { approvals, todayDay } = loadApprovals(rawApprovals, ledger, today);
  const approvalByObject = new Map(approvals.approvals.map(entry => [entry.objectId, entry]));
  const rowByObject = new Map(ledger.rows.map(row => [row.objectId, row]));
  const items: RatchetItem[] = [];

  for (const row of ledger.rows) {
    const unverified = UNVERIFIED_VERDICTS.includes(row.verdict);
    if (!row.contractViolated && !unverified) continue;
    const approval = approvalByObject.get(row.objectId);
    const location = callLocation(row);

    if (!approval) {
      items.push({
        objectId: row.objectId,
        state: unverified ? "UNVERIFIED" : "NEW",
        verdict: row.verdict,
        approvedVerdict: null, expiresOn: null, owner: null, reason: null,
        location, evidenceMoved: false,
        blocking: !unverified,
        note: unverified
          ? "查不了不等于通过；这条永远不能进批准文件。"
          : "契约违反，且没有批准覆盖 —— 默认阻断。",
      });
      continue;
    }

    if (row.verdict !== approval.verdict) {
      items.push({
        objectId: row.objectId,
        state: "CHANGED",
        verdict: row.verdict,
        approvedVerdict: approval.verdict,
        expiresOn: approval.expiresOn, owner: approval.owner, reason: approval.reason,
        location, evidenceMoved: false,
        blocking: true,
        note: `批准的是 ${approval.verdict}，实际是 ${row.verdict} —— 形态变了按新债算，不继承旧批准。`,
      });
      continue;
    }

    const expires = dayNumber(approval.expiresOn);
    const expired = expires !== null && expires < todayDay;
    const moved = approval.evidenceLocation !== "" && approval.evidenceLocation !== location;
    items.push({
      objectId: row.objectId,
      state: expired ? "EXPIRED" : "APPROVED",
      verdict: row.verdict,
      approvedVerdict: approval.verdict,
      expiresOn: approval.expiresOn, owner: approval.owner, reason: approval.reason,
      location, evidenceMoved: moved,
      blocking: expired,
      note: expired
        ? `批准已于 ${approval.expiresOn} 到期，欠债还在 —— 要么修，要么重新裁决。`
        : `已批准至 ${approval.expiresOn}（${approval.owner}）。${moved ? "证据位置已变，注意复核。" : ""}`.trim(),
    });
  }

  for (const approval of approvals.approvals) {
    const row = rowByObject.get(approval.objectId);
    // 加载期已保证 objectId 命中本台账，这里是防御性兜底：命中不了就不算还清。
    if (!row || row.contractViolated || UNVERIFIED_VERDICTS.includes(row.verdict)) continue;
    items.push({
      objectId: approval.objectId,
      state: "BURNED_DOWN",
      verdict: row.verdict,
      approvedVerdict: approval.verdict,
      expiresOn: approval.expiresOn, owner: approval.owner, reason: approval.reason,
      location: callLocation(row), evidenceMoved: false,
      blocking: false,
      note: "批准过的问题这次没了。请删掉这条批准，否则批准文件会退化成永久白名单。",
    });
  }

  items.sort((a, b) => Number(b.blocking) - Number(a.blocking) || a.objectId.localeCompare(b.objectId));
  const count = (state: RatchetState) => items.filter(item => item.state === state).length;
  const blocking = items.filter(item => item.blocking).length;

  return RatchetReportSchema.parse({
    version: "0.1",
    targetId: ledger.targetId,
    contractSha256: ledger.contractSha256,
    approvedOn: approvals.approvedOn,
    checkedOn: today,
    status: blocking > 0 ? "ratchet-breached" : "ratchet-holds",
    counts: {
      approved: count("APPROVED"),
      newDebt: count("NEW"),
      changed: count("CHANGED"),
      expired: count("EXPIRED"),
      burnedDown: count("BURNED_DOWN"),
      unverified: count("UNVERIFIED"),
      blocking,
    },
    items,
    blocking: blocking > 0,
    modelCalled: false,
    sourceModified: false,
  });
}

export function draftApprovals(ledger: RatchetInput, approvedOn: string): ApprovalDraft {
  const approvals: ApprovalDraft["approvals"] = ledger.rows
    .filter(row => row.contractViolated)
    .map(row => ({
      objectId: row.objectId,
      verdict: row.verdict as AssetVerdict,
      evidenceLocation: callLocation(row) ?? "",
      reason: "" as const,
      owner: "" as const,
      expiresOn: "" as const,
    }))
    .sort((a, b) => a.objectId.localeCompare(b.objectId));
  return {
    version: "0.1",
    status: "draft",
    targetId: ledger.targetId,
    contractSha256: ledger.contractSha256,
    approvedOn,
    note: "这是工具生成的草稿，不是批准。必须由人逐条填写 reason / owner / expiresOn，"
      + "把 status 改成 approved，才会被识别。空白、占位符或超过 365 天的条目会被拒。",
    approvals,
  };
}

export function ratchetMarkdown(report: RatchetReport): string {
  const { counts } = report;
  const lines: string[] = [];
  lines.push("## 债务棘轮", "");
  lines.push(report.blocking
    ? "- 结论：**棘轮被突破** —— 有新增或形态变化的欠债没有获得批准。"
    : "- 结论：**棘轮守住** —— 现有欠债都在批准的账面内。");
  lines.push(`- 账面：已批准 ${counts.approved}｜新增 ${counts.newDebt}｜形态变化 ${counts.changed}`
    + `｜到期 ${counts.expired}｜已还清 ${counts.burnedDown}｜未核实 ${counts.unverified}（不可批准）`);
  lines.push(`- 批准 ${report.approvedOn} 签署；契约哈希 ${report.contractSha256.slice(0, 12)}…；核对日 ${report.checkedOn}`);
  lines.push("", "| 对象 | 状态 | 判定 | 说明 |", "|---|---|---|---|");
  for (const item of report.items) {
    lines.push(`| \`${item.objectId}\` | ${item.state} | \`${item.verdict}\` | ${item.note} |`);
  }
  lines.push("", "### 棘轮的边界", "");
  lines.push(
    "- 承认欠债是设计决定；承认「不知道」不是。`EXISTENCE_UNVERIFIED` 永远不能进批准文件。",
    "- 批准只对签下的 `objectId` + 判定生效；判定形态一变，按新债算，不继承旧批准。",
    `- 到期即失效，单条最长 ${APPROVAL_MAX_HORIZON_DAYS} 天 —— 防止欠债变成永久白名单。`,
    "- 已还清的条目必须从批准文件里删掉，否则下次形态再变会被误读成「一直欠着」。",
    "- 工具只生成草稿，不生成批准；草稿文件会被直接拒绝。批准是人做的决定。",
    "- 本判定不调用模型，也不修改游戏源码与素材。",
  );
  return lines.join("\n");
}

export function ratchetSummaryLine(report: RatchetReport): string {
  const { counts } = report;
  if (report.blocking) {
    return `  棘轮：被突破 —— 新增 ${counts.newDebt}，形态变化 ${counts.changed}，到期 ${counts.expired}（退出码 1）。`;
  }
  if (counts.unverified > 0) {
    return `  棘轮：守住 —— 已批准 ${counts.approved}，已还清 ${counts.burnedDown}；`
      + `但未核实 ${counts.unverified} 仍置红（查不了不等于通过）。`;
  }
  return `  棘轮：守住 —— 已批准 ${counts.approved}，已还清 ${counts.burnedDown}，无未核实项。`;
}
