import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { runsRoot } from "./paths.ts";

/**
 * 字形覆盖审计（T2.6 / D31，2026-11-10）。
 *
 * 为什么单独做：编辑器有 OS 字体回退，**缺字只在实机暴露**（变成豆腐块/方块）。
 * 判据不能信运行时 `Font.HasCharacter`，只能拿"构建期导出的字符集清单"对比语料。
 *
 * 清单格式（RegexRealm 的 subset_font.py 产物）：
 *   font_bytes=364192
 *   glyphs=1928
 *   chars=<字符集字符串>
 */

export interface CharsetManifest {
  fontBytes: number | null;
  glyphs: number | null;
  chars: Set<string>;
}

export function parseCharsetFile(text: string): CharsetManifest {
  const fontBytesMatch = /^font_bytes=(\d+)$/m.exec(text);
  const glyphsMatch = /^glyphs=(\d+)$/m.exec(text);
  const charsMatch = /^chars=(.*)$/m.exec(text);
  if (!charsMatch) throw new Error("GLYPH_CHARSET_INVALID");
  return {
    fontBytes: fontBytesMatch ? Number(fontBytesMatch[1]) : null,
    glyphs: glyphsMatch ? Number(glyphsMatch[1]) : null,
    chars: new Set([...(charsMatch[1] ?? "")]),
  };
}

/** 需要字形的字符：非 ASCII。控制符与空白不计。 */
export function needsGlyph(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return false;
  if (code < 0x20) return false;
  // 零宽/方向控制符不需要字形
  return ![0x200b, 0x200c, 0x200d, 0xfeff].includes(code);
}

export interface MissingGlyph {
  char: string;
  codePoint: string;
  count: number;
  sources: string[];
}

export interface GlyphAuditResult {
  totalUnique: number;
  covered: number;
  missing: MissingGlyph[];
  perSource: { id: string; chars: number; missing: number }[];
}

export function auditGlyphs(
  charset: ReadonlySet<string>, sources: readonly { id: string; text: string }[],
): GlyphAuditResult {
  const wanted = new Map<string, { count: number; sources: Set<string> }>();
  const perSource: GlyphAuditResult["perSource"] = [];

  for (const source of sources) {
    const local = new Set<string>();
    for (const char of source.text) {
      if (!needsGlyph(char)) continue;
      local.add(char);
      const entry = wanted.get(char) ?? { count: 0, sources: new Set<string>() };
      entry.count += 1;
      entry.sources.add(source.id);
      wanted.set(char, entry);
    }
    perSource.push({
      id: source.id, chars: local.size,
      missing: [...local].filter(char => !charset.has(char)).length,
    });
  }

  const missing: MissingGlyph[] = [];
  for (const [char, entry] of wanted) {
    if (charset.has(char)) continue;
    missing.push({
      char,
      codePoint: `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`,
      count: entry.count,
      sources: [...entry.sources].sort(),
    });
  }
  missing.sort((a, b) => b.count - a.count || a.codePoint.localeCompare(b.codePoint));

  return {
    totalUnique: wanted.size,
    covered: wanted.size - missing.length,
    missing,
    perSource,
  };
}

export interface GlyphRunResult {
  directory: string;
  result: GlyphAuditResult;
  blocking: boolean;
  manifest: { glyphs: number | null; fontBytes: number | null };
}

export async function runGlyphAudit(
  charsetPath: string, sourcePaths: readonly string[], root: string, runsDir?: string,
): Promise<GlyphRunResult> {
  if (sourcePaths.length === 0) throw new Error("GLYPH_SOURCES_REQUIRED");
  const manifest = parseCharsetFile(await readFile(charsetPath, "utf8"));
  const sources: { id: string; text: string }[] = [];
  for (const path of sourcePaths) {
    // 文本文件直接读；JSON 也按原文扫（值里的中文同样需要字形）。
    sources.push({ id: basename(path), text: await readFile(path, "utf8") });
  }
  const result = auditGlyphs(manifest.chars, sources);
  const blocking = result.missing.length > 0;

  const directory = join(runsRoot(root, runsDir), `glyph-audit-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "glyph.json"), JSON.stringify({
    charset: { glyphs: manifest.glyphs, fontBytes: manifest.fontBytes },
    ...result,
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Glyph audit",
    "",
    `- 字符集：${manifest.glyphs ?? "?"} 字形 / ${manifest.fontBytes ?? "?"} 字节`,
    `- 语料唯一非 ASCII 字符：${result.totalUnique}，覆盖 ${result.covered}`,
    `- 缺字：**${result.missing.length}**`,
    "",
    ...(result.missing.length === 0 ? ["未发现缺字。"] : [
      "| 字符 | 码位 | 出现次数 | 来源 |",
      "|---|---|---|---|",
      ...result.missing.map(item => `| ${item.char} | ${item.codePoint} | ${item.count} | ${item.sources.join(", ")} |`),
    ]),
    "",
    "## 口径",
    "",
    "- 只对比「构建期导出的字符集清单」，不信运行时 `Font.HasCharacter`（编辑器有 OS 回退，会假绿）。",
    "- 非 ASCII 字符都算需要字形（含中文标点与全角符号）；零宽/方向控制符除外。",
    "- 统计的是**语料里真实出现**的字符，不按码表全量推断。",
  ].join("\n"));

  return {
    directory, result, blocking,
    manifest: { glyphs: manifest.glyphs, fontBytes: manifest.fontBytes },
  };
}
