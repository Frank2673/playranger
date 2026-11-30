import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { runsRoot } from "./paths.ts";

/**
 * 伪本地化溢出预判（T2.6 / D32，2026-11-10）。
 *
 * 只做纯文本计算：给每条文案按 +35%（可配）膨胀，和"每行最大字符数"比，
 * 提前指出"翻译后一定放不下"的条目。不做渲染、不碰截图。
 *
 * 为什么 +35%：德语/俄语相对英文的常见膨胀区间是 30–40%，业界常取 35% 做伪本地化。
 */

export const PseudoInputSchema = z.object({
  version: z.literal("0.1"),
  /** 膨胀系数：0.35 = +35%。 */
  expansion: z.number().min(0).max(2).default(0.35),
  items: z.array(z.object({
    key: z.string().min(1).max(120),
    text: z.string().min(0).max(2000),
    /** 该条目所在控件的单行字符上限；不填表示不判溢出。 */
    maxChars: z.number().int().min(1).max(2000).nullable().default(null),
    /** 是否需要阿拉伯语/希伯来语的双向排版复查（不含长度）。 */
    rtl: z.boolean().default(false),
  }).strict()).min(1).max(2000),
}).strict();

export type PseudoInput = z.infer<typeof PseudoInputSchema>;

/** 伪本地化后的字符数：按码点计数，首尾各加一个方括号标记。 */
export function pseudoLength(text: string, expansion = 0.35): number {
  const length = [...text].length;
  return Math.ceil(length * (1 + expansion)) + 2;
}

/** 生成可读的伪文本（长度可控，便于人工扫一眼）。 */
export function pseudoText(text: string, expansion = 0.35): string {
  const target = pseudoLength(text, expansion) - 2;
  const chars = [...text];
  if (chars.length === 0) return `[${"·".repeat(Math.max(0, target))}]`;
  const out: string[] = [];
  for (let index = 0; index < target; index++) out.push(chars[index % chars.length]!);
  return `[${out.join("")}]`;
}

export interface PseudoFinding {
  code: "PSEUDO_OVERFLOW" | "RTL_REVIEW";
  severity: "high" | "medium";
  key: string;
  original: number;
  pseudo: number;
  maxChars: number | null;
  message: string;
}

export interface PseudoVerdict {
  expansion: number;
  items: { key: string; original: number; pseudo: number; maxChars: number | null; overflow: boolean }[];
  findings: PseudoFinding[];
  blocking: boolean;
}

export function evaluatePseudo(input: PseudoInput): PseudoVerdict {
  const items: PseudoVerdict["items"] = [];
  const findings: PseudoFinding[] = [];

  for (const item of input.items) {
    const original = [...item.text].length;
    const pseudo = pseudoLength(item.text, input.expansion);
    const overflow = item.maxChars !== null && pseudo > item.maxChars;
    items.push({ key: item.key, original, pseudo, maxChars: item.maxChars, overflow });
    if (overflow) {
      findings.push({
        code: "PSEUDO_OVERFLOW", severity: "high", key: item.key,
        original, pseudo, maxChars: item.maxChars,
        message: `+${Math.round(input.expansion * 100)}% 后约 ${pseudo} 字符，超过上限 ${item.maxChars}（原文 ${original}）`,
      });
    }
    if (item.rtl) {
      findings.push({
        code: "RTL_REVIEW", severity: "medium", key: item.key,
        original, pseudo, maxChars: item.maxChars,
        message: "标记了 RTL：需要阿拉伯语/希伯来语的双向排版复查（长度之外的问题）",
      });
    }
  }

  return { expansion: input.expansion, items, findings, blocking: findings.some(item => item.severity === "high") };
}

export interface PseudoRunResult {
  directory: string;
  verdict: PseudoVerdict;
}

export async function runPseudoAudit(
  inputPath: string, root: string, runsDir?: string,
): Promise<PseudoRunResult> {
  const input = PseudoInputSchema.parse(JSON.parse(await readFile(inputPath, "utf8")));
  const verdict = evaluatePseudo(input);
  const directory = join(runsRoot(root, runsDir), `pseudo-audit-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "pseudo.json"), JSON.stringify(verdict, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Pseudo-locale audit",
    "",
    `- 膨胀：+${Math.round(verdict.expansion * 100)}%`,
    `- 条目：${verdict.items.length}，溢出：${verdict.items.filter(item => item.overflow).length}`,
    `- 结论：**${verdict.blocking ? "FAIL" : "PASS"}**`,
    "",
    "| key | 原文 | 伪本地化 | 上限 | 溢出 |",
    "|---|---|---|---|---|",
    ...verdict.items.map(item => `| ${item.key} | ${item.original} | ${item.pseudo} | ${item.maxChars ?? "-"} | ${item.overflow ? "是" : "否"} |`),
    "",
    "## 口径",
    "",
    "- 纯文本计算：按码点计长度，首尾各加一个标记括号（+2）。",
    "- `maxChars` 必须由人给（控件宽度是设计决定）；不给就只报长度不判溢出。",
    "- +35% 是同行常见膨胀区间（30–40%）的中值，不是对某一种语言的精确测量。",
  ].join("\n"));
  return { directory, verdict };
}
