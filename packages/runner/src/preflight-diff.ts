import { readFile, stat } from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot } from "./paths.ts";

/**
 * 三类体检产物的增量对比（T2.2 / D14，2026-11-10）。
 *
 * 只做「跨两次体检的增量报告」，不新建第二套台账：
 * - 规则不变量：`preflight-rules` → `report.json`（其 ruleId 已注明"稳定标识，可用于 diff"）
 * - GUID 闭包：`asset-closure` → `closure.json`
 * - 包体预测：`preflight-budget` → `budget.json`
 *
 * 三条纪律：
 * 1) 指纹不含时间戳与顺序；
 * 2) 检查面不一致（一侧缺某类产物）就**不可比**，不把"没查"说成"已修复"；
 * 3) 只在同类证据两侧都存在时，才允许给出 `resolved`。
 */

export type EvidenceKind = "rule" | "guid" | "budget";

export interface DiffEntry {
  key: string;
  kind: EvidenceKind;
  severity: "high" | "medium" | "info";
  label: string;
  message: string;
  metric?: number;
}

export interface CollectedEvidence {
  entries: DiffEntry[];
  sources: EvidenceKind[];
  missing: string[];
  /** 每类证据的"检查范围"指纹：两次不同参数（如换了 scan 列表/规则包）就不可比。 */
  scopes: Partial<Record<EvidenceKind, string>>;
}

export async function collectEvidence(directory: string): Promise<CollectedEvidence> {
  const entries: DiffEntry[] = [];
  const sources: EvidenceKind[] = [];
  const missing: string[] = [];
  const scopes: Partial<Record<EvidenceKind, string>> = {};

  const readJson = async (name: string): Promise<unknown | null> => {
    try {
      await stat(join(directory, name));
    } catch {
      return null;
    }
    return JSON.parse(await readFile(join(directory, name), "utf8"));
  };

  const rules = await readJson("report.json") as {
    packId?: unknown; checked?: Record<string, unknown>; findings?: unknown[];
  } | null;
  if (rules) {
    sources.push("rule");
    if (typeof rules.packId === "string") {
      const checked = rules.checked ?? {};
      scopes.rule = `rule:${rules.packId}:${String(checked.tags ?? "?")}:${String(checked.layers ?? "?")}`
        + `:${String(checked.physicsPairs ?? "?")}:${String(checked.strippingTokens ?? "?")}`;
    }
    for (const raw of (rules.findings ?? []) as {
      ruleId?: unknown; severity?: unknown; message?: unknown; evidence?: unknown;
    }[]) {
      if (typeof raw.ruleId !== "string") continue;
      const evidence = typeof raw.evidence === "string" ? raw.evidence : "";
      entries.push({
        key: `rule:${raw.ruleId}:${evidence}`,
        kind: "rule",
        severity: raw.severity === "high" ? "high" : "medium",
        label: raw.ruleId,
        message: typeof raw.message === "string" ? raw.message : "",
      });
    }
  } else {
    missing.push("report.json（preflight-rules）");
  }

  const closure = await readJson("closure.json") as {
    indexedGuids?: unknown; findings?: unknown[];
  } | null;
  if (closure) {
    sources.push("guid");
    // 闭包没有 targetId：用索引规模当"扫描深度"指纹（换 --scan / 开 PackageCache 会说谎）。
    if (typeof closure.indexedGuids === "number") scopes.guid = `guid:${closure.indexedGuids}`;
    for (const raw of (closure.findings ?? []) as {
      code?: unknown; severity?: unknown; file?: unknown; guid?: unknown; message?: unknown;
    }[]) {
      if (typeof raw.code !== "string") continue;
      const file = typeof raw.file === "string" ? raw.file : "";
      const guid = typeof raw.guid === "string" ? raw.guid : "";
      entries.push({
        key: `guid:${raw.code}:${file}:${guid}`,
        kind: "guid",
        severity: raw.severity === "high" ? "high" : "medium",
        label: `${raw.code} ${file}`,
        message: typeof raw.message === "string" ? raw.message : "",
      });
    }
  } else {
    missing.push("closure.json（asset-closure）");
  }

  const budget = await readJson("budget.json") as {
    targetId?: unknown; totalMib?: unknown; items?: { name?: unknown; mib?: unknown; kind?: unknown }[];
  } | null;
  if (budget) {
    sources.push("budget");
    if (typeof budget.targetId === "string") scopes.budget = `budget:${budget.targetId}`;
    if (typeof budget.totalMib === "number") {
      entries.push({
        key: "budget:__total__", kind: "budget", severity: "info",
        label: "总预测", message: `${budget.totalMib} MiB`, metric: budget.totalMib,
      });
    }
    for (const item of budget.items ?? []) {
      if (typeof item.name !== "string" || typeof item.mib !== "number") continue;
      entries.push({
        key: `budget:item:${item.name}`, kind: "budget", severity: "info",
        label: `资产 ${item.name}`, message: `${item.mib} MiB`, metric: item.mib,
      });
    }
  } else {
    missing.push("budget.json（preflight-budget）");
  }

  return { entries, sources, missing, scopes };
}

export interface DiffResult {
  introduced: DiffEntry[];
  persistent: DiffEntry[];
  resolved: DiffEntry[];
  changed: { before: DiffEntry; after: DiffEntry }[];
  comparable: boolean;
  reason: string;
  scopeMismatch: EvidenceKind[];
  sources: { baseline: EvidenceKind[]; current: EvidenceKind[] };
}

export function diffEvidence(baseline: CollectedEvidence, current: CollectedEvidence): DiffResult {
  const before = new Map(baseline.entries.map(entry => [entry.key, entry]));
  const after = new Map(current.entries.map(entry => [entry.key, entry]));
  const introduced: DiffEntry[] = [];
  const persistent: DiffEntry[] = [];
  const changed: { before: DiffEntry; after: DiffEntry }[] = [];

  for (const [key, entry] of after) {
    const previous = before.get(key);
    if (!previous) {
      introduced.push(entry);
      continue;
    }
    if (previous.metric !== undefined && entry.metric !== undefined && previous.metric !== entry.metric) {
      changed.push({ before: previous, after: entry });
      continue;
    }
    if (previous.severity !== entry.severity) {
      changed.push({ before: previous, after: entry });
      continue;
    }
    persistent.push(entry);
  }

  // 只有两侧都检查了同一类证据、且检查范围一致，才允许说"已消失"。
  const shared = baseline.sources.filter(source => current.sources.includes(source));
  const scopeMismatch = shared.filter(source => {
    const a = baseline.scopes[source];
    const b = current.scopes[source];
    return a !== undefined && b !== undefined && a !== b;
  });
  const comparable = baseline.sources.length > 0
    && current.sources.length > 0
    && baseline.sources.every(source => current.sources.includes(source))
    && scopeMismatch.length === 0;
  const resolved = comparable
    ? [...before.values()].filter(entry => !after.has(entry.key))
    : [];

  return {
    introduced, persistent, resolved, changed, comparable, scopeMismatch,
    reason: comparable
      ? "检查面与检查范围一致，可比较"
      : scopeMismatch.length > 0
        ? `同类证据的检查范围不同（${scopeMismatch.join("、")}），不给出「已修复」结论`
        : "检查面不一致（有证据类型只在一侧出现），不给出「已修复」结论",
    sources: { baseline: baseline.sources, current: current.sources },
  };
}

export interface DiffRunResult {
  directory: string;
  diff: DiffResult;
  blocking: boolean;
}

export async function runPreflightDiff(
  baselineDir: string, currentDir: string, root: string, runsDir?: string,
): Promise<DiffRunResult> {
  const [baseline, current] = await Promise.all([
    collectEvidence(baselineDir), collectEvidence(currentDir),
  ]);
  if (baseline.sources.length === 0 && current.sources.length === 0) {
    throw new Error("DIFF_NO_EVIDENCE");
  }
  const diff = diffEvidence(baseline, current);
  const blocking = diff.introduced.length > 0 || !diff.comparable;

  const directory = join(runsRoot(root, runsDir), `preflight-diff-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "diff.json"), JSON.stringify(diff, null, 2));
  const line = (entry: DiffEntry) => `- [${entry.severity}] ${entry.label}${entry.message ? `：${entry.message}` : ""}`;
  await writeFile(join(directory, "report.md"), [
    "# Preflight diff（只报增量）",
    "",
    `- 基线检查面：${diff.sources.baseline.join(", ") || "(空)"}`,
    `- 当前检查面：${diff.sources.current.join(", ") || "(空)"}`,
    `- 可比：**${diff.comparable ? "是" : "否"}** —— ${diff.reason}`,
    ...(diff.scopeMismatch.length > 0 ? [`- 范围不一致：${diff.scopeMismatch.join("、")}`] : []),
    "",
    `## 新增（introduced）：${diff.introduced.length}`,
    "",
    ...(diff.introduced.length > 0 ? diff.introduced.map(line) : ["无"]),
    "",
    `## 仍在（persistent）：${diff.persistent.length}`,
    "",
    ...(diff.persistent.length > 0 ? diff.persistent.map(line) : ["无"]),
    "",
    `## 已消失（resolved）：${comparableSafe(diff)}`,
    "",
    ...(diff.resolved.length > 0 ? diff.resolved.map(line) : ["无"]),
    "",
    `## 变化（changed）：${diff.changed.length}`,
    "",
    ...(diff.changed.length > 0
      ? diff.changed.map(item => `- ${item.before.label}：${item.before.message} → ${item.after.message}`)
      : ["无"]),
    "",
    "## 口径",
    "",
    "- 指纹不含时间戳与顺序；`changed` 只在严重度或数值变化时出现。",
    "- 检查面或**检查范围**不一致时不给 resolved：一侧没查 ≠ 问题已修复。",
    "- 只对比已有产物，不重新体检；先跑三类体检再把目录指过来。",
  ].join("\n"));

  return { directory, diff, blocking };
}

function comparableSafe(diff: DiffResult): string {
  return diff.comparable ? String(diff.resolved.length) : "不可比（不判定）";
}
