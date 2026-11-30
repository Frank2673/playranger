import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { runsRoot } from "./paths.ts";

/**
 * 对比度语义（T2.6 / D33，2026-11-10）。
 *
 * 两把尺子分工（这是本项目踩过的坑）：
 * - **大色块**（面板 vs 背景、机甲 vs 地面）用 CIELAB 的 ΔL*：WCAG CR 在暗色之间天然趋近 1，看不出"两个都很暗但应该能分辨"；
 * - **文本**用 WCAG CR（4.5 / 3.0 大字号）。
 *
 * 校准说明：本项目自建色板门用的是它自己的 L* 实现，算出来的 ΔL* 与本模块
 * （标准 sRGB→相对亮度→CIELAB）**不在同一刻度上**，数值不可直接对比。
 * 本模块只用可复算的标准公式：黑白 CR=21、黑白 ΔL*=100。
 * 历史缺陷（面板 vs 背景看起来糊、白字压金底不可读）仍能被抓到，只是数值不同—
 * 所以门槛应由使用方按自己的刻度设定，不要照抄别处的 5/6/8。
 */

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const ContrastInputSchema = z.object({
  version: z.literal("0.1"),
  pairs: z.array(z.object({
    name: z.string().min(1).max(80),
    fg: Hex,
    bg: Hex,
    kind: z.enum(["text", "surface"]),
    /** 文本用：≥18pt 或 ≥14pt 粗体按大字号处理（3.0）。 */
    largeText: z.boolean().default(false),
  }).strict()).min(1).max(500),
  budgets: z.object({
    textCr: z.number().positive().max(21).default(4.5),
    largeTextCr: z.number().positive().max(21).default(3.0),
    surfaceDeltaL: z.number().positive().max(100).default(6),
  }).strict().default({ textCr: 4.5, largeTextCr: 3.0, surfaceDeltaL: 6 }),
}).strict();

export type ContrastInput = z.infer<typeof ContrastInputSchema>;

function parseHex(hex: string): { r: number; g: number; b: number } {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 相对亮度（0..1）。 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 对比度（1..21）。 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** CIELAB 的 L*（0..100），以相对亮度算。 */
export function lightness(hex: string): number {
  const y = relativeLuminance(hex);
  const f = y > 216 / 24389 ? Math.cbrt(y) : (24389 / 27 * y + 16) / 116;
  return Math.round((116 * f - 16) * 10) / 10;
}

export function deltaLstar(a: string, b: string): number {
  return Math.round(Math.abs(lightness(a) - lightness(b)) * 10) / 10;
}

export interface ContrastFinding {
  code: "TEXT_CONTRAST_LOW" | "SURFACE_DELTA_LOW";
  severity: "high";
  name: string;
  measured: number;
  required: number;
  message: string;
}

export interface ContrastVerdict {
  pairs: {
    name: string; kind: "text" | "surface";
    cr: number; deltaL: number;
    required: number; passed: boolean;
  }[];
  findings: ContrastFinding[];
  blocking: boolean;
}

export function evaluateContrast(input: ContrastInput): ContrastVerdict {
  const pairs: ContrastVerdict["pairs"] = [];
  const findings: ContrastFinding[] = [];

  for (const pair of input.pairs) {
    const cr = contrastRatio(pair.fg, pair.bg);
    const dl = deltaLstar(pair.fg, pair.bg);
    if (pair.kind === "text") {
      const required = pair.largeText ? input.budgets.largeTextCr : input.budgets.textCr;
      const passed = cr >= required;
      pairs.push({ name: pair.name, kind: "text", cr, deltaL: dl, required, passed });
      if (!passed) {
        findings.push({
          code: "TEXT_CONTRAST_LOW", severity: "high", name: pair.name,
          measured: cr, required,
          message: `文本对比度 ${cr}:1 低于 ${required}:1（${pair.fg} on ${pair.bg}）`,
        });
      }
      continue;
    }
    const required = input.budgets.surfaceDeltaL;
    const passed = dl >= required;
    pairs.push({ name: pair.name, kind: "surface", cr, deltaL: dl, required, passed });
    if (!passed) {
      findings.push({
        code: "SURFACE_DELTA_LOW", severity: "high", name: pair.name,
        measured: dl, required,
        message: `色块 ΔL* ${dl} 低于 ${required}（${pair.fg} vs ${pair.bg}）；两者都会显得糊在一起`,
      });
    }
  }

  return { pairs, findings, blocking: findings.length > 0 };
}

export interface ContrastRunResult {
  directory: string;
  verdict: ContrastVerdict;
}

export async function runContrastAudit(
  inputPath: string, root: string, runsDir?: string,
): Promise<ContrastRunResult> {
  const input = ContrastInputSchema.parse(JSON.parse(await readFile(inputPath, "utf8")));
  const verdict = evaluateContrast(input);
  const directory = join(runsRoot(root, runsDir), `contrast-audit-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "contrast.json"), JSON.stringify(verdict, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Contrast audit",
    "",
    "| 名称 | 类型 | 实测 | 门槛 | 结果 |",
    "|---|---|---|---|---|",
    ...verdict.pairs.map(pair => `| ${pair.name} | ${pair.kind} | ${pair.kind === "text" ? `${pair.cr}:1` : `ΔL* ${pair.deltaL}`} | ${pair.required} | ${pair.passed ? "PASS" : "FAIL"} |`),
    "",
    `结论：**${verdict.blocking ? "FAIL" : "PASS"}**`,
    "",
    "## 口径",
    "",
    "- 文本用 WCAG CR（默认 4.5；大字号 3.0）；大色块用 CIELAB ΔL*（默认 6）。",
    "- 为什么大色块不用 CR：暗色之间 CR 天然趋近 1，看不出「两个都很暗但应该能分辨」。",
    "- L* 由 sRGB→相对亮度→CIELAB 计算，与项目色板门同源公式。",
  ].join("\n"));
  return { directory, verdict };
}
