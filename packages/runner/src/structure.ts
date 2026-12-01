import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { runsRoot } from "./paths.ts";
import { parseRepro } from "./repro.ts";
import { executeSequence } from "./sequence-run.ts";

/**
 * 状态级结构断言（T2.4 / D23，2026-11-10）。
 *
 * 与已有两层的分工：
 * - `patrol` 的 assert-visible / assert-text：**DOM 选择器级**；
 * - `visual-review`：**VLM 语义级**（要凭据）；
 * - 本模块：**游戏状态级**——字段在不在、数量对不对、坐标是否越界、数字是否有限。
 *
 * 不做像素比对：像素 diff 在动画/抗锯齿下误报极高，且不能解释原因。
 */

export const StructureRulesSchema = z.object({
  version: z.literal("0.1"),
  /** 必须存在且非 null 的字段路径，如 "gate.pattern"。 */
  requirePaths: z.array(z.string().min(1).max(120)).max(50).default([]),
  /** 数组字段最少元素数：如 tokens >= 6。 */
  minArrayLength: z.array(z.object({
    path: z.string().min(1).max(120),
    min: z.number().int().min(0).max(10000),
  }).strict()).max(20).default([]),
  /** 必须出现的离散取值，如 token.station 覆盖 0/1/2。 */
  requireValues: z.array(z.object({
    path: z.string().min(1).max(120),
    values: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1).max(50),
  }).strict()).max(20).default([]),
  /** 数值范围（闭区间）。 */
  numericRanges: z.array(z.object({
    path: z.string().min(1).max(120),
    min: z.number(), max: z.number(),
  }).strict()).max(20).default([]),
  /** 全量扫描 NaN / Infinity，默认开。 */
  finiteNumbers: z.boolean().default(true),
}).strict();

export type StructureRules = z.infer<typeof StructureRulesSchema>;

export interface StructureFinding {
  code:
    | "MISSING_PATH"
    | "ARRAY_TOO_SHORT"
    | "VALUE_MISSING"
    | "NUMBER_OUT_OF_RANGE"
    | "NON_FINITE_NUMBER"
    | "PATH_NOT_ARRAY";
  severity: "high" | "medium";
  path: string;
  message: string;
}

function getPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** 收集数组字段里的某个子字段取值（如 tokens[].station）。 */
function collectSubValues(value: unknown, path: string): unknown[] {
  const [head, ...rest] = path.split(".");
  if (head === undefined) return [];
  if (rest.length === 0) {
    const target = getPath(value, head);
    return Array.isArray(target) ? target : [target];
  }
  const target = getPath(value, head);
  if (!Array.isArray(target)) return [];
  return target.flatMap(item => collectSubValues(item, rest.join(".")));
}

function scanNonFinite(value: unknown, path: string, found: StructureFinding[]): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      found.push({ code: "NON_FINITE_NUMBER", severity: "high", path, message: `${path} = ${String(value)}` });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanNonFinite(item, `${path}[${index}]`, found));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      scanNonFinite(inner, path === "" ? key : `${path}.${key}`, found);
    }
  }
}

/** 纯判定：给定状态投影，产出结构问题清单。 */
export function structuralFindings(observation: unknown, rules: StructureRules): StructureFinding[] {
  const findings: StructureFinding[] = [];

  for (const path of rules.requirePaths) {
    const value = getPath(observation, path);
    if (value === undefined || value === null) {
      findings.push({ code: "MISSING_PATH", severity: "high", path, message: `缺少字段 ${path}` });
    }
  }

  for (const rule of rules.minArrayLength) {
    const value = getPath(observation, rule.path);
    if (!Array.isArray(value)) {
      findings.push({
        code: "PATH_NOT_ARRAY", severity: "high", path: rule.path,
        message: `${rule.path} 不是数组（实际 ${typeof value}）`,
      });
      continue;
    }
    if (value.length < rule.min) {
      findings.push({
        code: "ARRAY_TOO_SHORT", severity: "high", path: rule.path,
        message: `${rule.path} 只有 ${value.length} 个，要求 ≥ ${rule.min}`,
      });
    }
  }

  for (const rule of rules.requireValues) {
    const actual = new Set(collectSubValues(observation, rule.path));
    const missing = rule.values.filter(want => !actual.has(want));
    if (missing.length > 0) {
      findings.push({
        code: "VALUE_MISSING", severity: "medium", path: rule.path,
        message: `${rule.path} 缺少取值 ${missing.map(value => String(value)).join("、")}`,
      });
    }
  }

  for (const rule of rules.numericRanges) {
    const value = getPath(observation, rule.path);
    if (typeof value !== "number") {
      findings.push({
        code: "MISSING_PATH", severity: "high", path: rule.path,
        message: `${rule.path} 不是数字（实际 ${typeof value}）`,
      });
      continue;
    }
    if (value < rule.min || value > rule.max) {
      findings.push({
        code: "NUMBER_OUT_OF_RANGE", severity: "high", path: rule.path,
        message: `${rule.path} = ${value}，允许范围 [${rule.min}, ${rule.max}]`,
      });
    }
  }

  if (rules.finiteNumbers) scanNonFinite(observation, "", findings);
  return findings;
}

export interface StructureRunResult {
  directory: string;
  findings: StructureFinding[];
  blocking: boolean;
  digest: string;
  elapsedMs: number;
}

export async function runStructureCheck(
  reproPath: string, rulesPath: string, root: string, runsDir?: string,
): Promise<StructureRunResult> {
  const startedAt = Date.now();
  const repro = parseRepro(JSON.parse(await readFile(reproPath, "utf8")));
  const rules = StructureRulesSchema.parse(JSON.parse(await readFile(rulesPath, "utf8")));
  const run = await executeSequence(repro, repro.steps);
  if (run.readyMs === null) throw new Error("STRUCTURE_NOT_READY");

  const findings = structuralFindings(run.finalProjection, rules);
  const blocking = findings.some(item => item.severity === "high");
  const directory = join(runsRoot(root, runsDir), `structure-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "structure.json"), JSON.stringify({
    reproId: repro.id, digest: run.finalDigest, findings, blocking,
    elapsedMs: Date.now() - startedAt,
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Structural check",
    "",
    `- repro：${repro.id}`,
    `- 终态摘要：${run.finalDigest}`,
    `- 结论：**${findings.length === 0 ? "PASS" : blocking ? "FAIL" : "WARN"}**`,
    "",
    ...(findings.length === 0
      ? ["未发现结构问题。"]
      : ["| 判定 | 级别 | 路径 | 说明 |", "|---|---|---|---|",
        ...findings.map(item => `| ${item.code} | ${item.severity} | ${item.path || "-"} | ${item.message} |`)]),
    "",
    "## 口径",
    "",
    "- 只判**状态结构**：字段存在性、数组长度、离散取值、数值范围、NaN/Infinity。",
    "- 不做像素比对：动画与抗锯齿下误报高，且无法解释原因。",
    "- 只跑一次；重复稳定性归 `repro matrix`，不在这里重复。",
  ].join("\n"));

  return { directory, findings, blocking, digest: run.finalDigest, elapsedMs: Date.now() - startedAt };
}
