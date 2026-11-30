import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssertionCandidate } from "./derive.ts";
import { parseRepro, type Repro } from "./repro.ts";
import { runsRoot } from "./paths.ts";

/**
 * 端到端报告（T2.1 / D10，2026-11-10）。
 *
 * 把散落在不同目录的四类证据缝成一份四节报告：运行结果 / 复现记录 / 最小化 / 候选断言。
 * 沿用既有纪律：结论、证据、限制、未知——**未知段必须非空**，不许写成"一切正常"。
 */

export interface DossierInput {
  runId: string;
  artifact: {
    success?: unknown; trap?: unknown; consoleErrors?: unknown; pageErrors?: unknown;
    p95Ms?: unknown; softwareRenderer?: unknown;
  } | null;
  repro: Repro | null;
  minimized: Repro | null;
  candidates: AssertionCandidate[] | null;
}

const asText = (value: unknown): string => (value === undefined || value === null ? "未提供" : String(value));
const asCount = (value: unknown): number => (typeof value === "number" ? value : 0);

export function dossierMarkdown(input: DossierInput): string {
  const blocking = (input.candidates ?? []).filter(item => item.severity === "blocking");
  const advisory = (input.candidates ?? []).filter(item => item.severity === "advisory");
  const reproSteps = input.repro?.steps.length ?? null;
  const minimizedSteps = input.minimized?.steps.length ?? null;
  const saved = reproSteps !== null && minimizedSteps !== null ? reproSteps - minimizedSteps : null;

  return [
    "# PlayRanger 端到端报告",
    "",
    `- 运行：\`${input.runId}\``,
    "",
    "## 结论",
    "",
    input.artifact
      ? `- 运行结果：success=${asText(input.artifact.success)}，trap=${asText(input.artifact.trap)}`
      : "- 运行结果：**未提供 artifact**（本次只有复现/候选证据）",
    input.repro
      ? `- 复现记录：\`${input.repro.id}\`（${reproSteps} 步，期望 ${input.repro.expected.outcome}）`
      : "- 复现记录：**未提供**",
    input.minimized
      ? `- 最小化：${minimizedSteps} 步${saved === null ? "" : `（较原记录少 ${saved} 步）`}`
      : "- 最小化：未提供",
    input.candidates
      ? `- 候选断言：${blocking.length} 个阻断 / ${advisory.length} 个提示`
      : "- 候选断言：未提供",
    "",
    "## 证据",
    "",
    "| 项 | 值 |",
    "|---|---|",
    `| console errors | ${input.artifact ? asCount(input.artifact.consoleErrors) : "未提供"} |`,
    `| page errors | ${input.artifact ? asCount(input.artifact.pageErrors) : "未提供"} |`,
    `| 帧时间 p95 | ${input.artifact ? `${asText(input.artifact.p95Ms)} ms` : "未提供"} |`,
    `| 软件渲染 | ${input.artifact ? asText(input.artifact.softwareRenderer) : "未提供"} |`,
    `| 复现 id | ${input.repro?.id ?? "未提供"} |`,
    `| 最小记录 id | ${input.minimized?.id ?? "未提供"} |`,
    "",
    ...(blocking.length > 0 ? [
      "### 阻断候选",
      "",
      "| 规则 | 事件 | 上限 | 建议动作 |",
      "|---|---|---|---|",
      ...blocking.map(item =>
        `| ${item.ruleId} | ${item.expression.eventId} | ${item.expression.max} | ${item.action.kind} |`),
      "",
    ] : []),
    ...(advisory.length > 0 ? [
      "### 提示候选",
      "",
      ...advisory.map(item => `- ${item.ruleId}（${item.expression.eventId}）：${item.action.note}`),
      "",
    ] : []),
    "## 限制",
    "",
    "- 复现与最小化只覆盖同构建、同视口、同录制；不证明跨构建可复现。",
    "- 位置偏移只作参考（不参与分叉判定），当前未设阈值断言。",
    "- 候选断言由日志事件派生，只说明「出现过」，不说明根因。",
    "- 最小化后的记录必须重放为 `same` 才可信；本报告不替代那次重放。",
    "",
    "## 未知（未验证）",
    "",
    "- 未验证玩法正确性：跑通 / 一致 ≠ 设计正确。",
    "- 未验证真机与多设备矩阵（浏览器宿主之外）。",
    "- 未使用 VLM：本报告不含画面语义结论。",
    "- 未做跨机器复跑；确定性结论仅在当前构建与 Node 版本下成立。",
    "",
  ].join("\n");
}

async function readJsonIfExists(path: string | null): Promise<unknown | null> {
  if (path === null) return null;
  try {
    await stat(path);
  } catch {
    return null;
  }
  return JSON.parse(await readFile(path, "utf8"));
}

export interface DossierResult {
  directory: string;
  markdown: string;
  blocking: number;
  advisory: number;
  reproId: string | null;
  minimizedSteps: number | null;
  elapsedMs: number;
}

export async function buildDossier(
  runDir: string, root: string,
  options: { runsDir?: string; candidatesPath?: string | null; minimizedPath?: string | null } = {},
): Promise<DossierResult> {
  const startedAt = Date.now();
  const artifact = await readJsonIfExists(join(runDir, "artifact.json")) as DossierInput["artifact"];
  const reproRaw = await readJsonIfExists(join(runDir, "repro.json"));
  const repro = reproRaw === null ? null : parseRepro(reproRaw);
  const minimizedRaw = await readJsonIfExists(options.minimizedPath ?? null);
  const minimized = minimizedRaw === null ? null : parseRepro(minimizedRaw);
  const candidatesRaw = await readJsonIfExists(options.candidatesPath ?? null);
  const candidates = Array.isArray(candidatesRaw) ? candidatesRaw as AssertionCandidate[] : null;

  const input: DossierInput = {
    runId: runDir.split(/[\\/]/).pop() ?? runDir,
    artifact, repro, minimized, candidates,
  };
  const markdown = dossierMarkdown(input);
  const directory = join(runsRoot(root, options.runsDir), `dossier-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "dossier.md"), markdown);
  await writeFile(join(directory, "dossier.json"), JSON.stringify({
    runId: input.runId,
    artifact: input.artifact,
    reproId: repro?.id ?? null,
    reproSteps: repro?.steps.length ?? null,
    minimizedId: minimized?.id ?? null,
    minimizedSteps: minimized?.steps.length ?? null,
    candidates: candidates?.map(item => ({ ruleId: item.ruleId, severity: item.severity })) ?? null,
  }, null, 2));

  return {
    directory, markdown,
    blocking: (candidates ?? []).filter(item => item.severity === "blocking").length,
    advisory: (candidates ?? []).filter(item => item.severity === "advisory").length,
    reproId: repro?.id ?? null,
    minimizedSteps: minimized?.steps.length ?? null,
    elapsedMs: Date.now() - startedAt,
  };
}
