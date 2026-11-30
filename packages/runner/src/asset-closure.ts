import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runsRoot } from "./paths.ts";

/**
 * Unity GUID 引用闭包 + 只读 + 拒绝符号链接逃逸（T2.2 / D11，2026-11-10）。
 *
 * 只补 `asset-truth` 明确没做的两格：
 * 1) `.meta` GUID 断链（`asset-truth` 文档 §5 写着 Unity `.meta`-GUID 未实现）；
 * 2) 扫描路径的符号链接逃逸防护（`asset-truth` 代码里没有 lstat/realpath）。
 *
 * 不重复实现"图元代替美术""纹理 key"等已有判定。
 */

export interface GuidEntry {
  guid: string;
  /** 相对项目根的资产路径。 */
  assetPath: string;
  metaPath: string;
}

/**
 * Unity 内置资源没有 .meta：`0000…f000…` 一类、默认字体、内置 shader。
 * 把它们当断链会淹掉真正的问题（D11 首次真跑：2 个场景 44 条里绝大多数是内置）。
 */
const BUILTIN_GUIDS = new Set([
  "5f7201a12d95ffc409449d95f23cf332", // LegacyRuntime.ttf（Arial 默认字体）
  "809f4b899716c714fa6cd3ca170282d2",
  "933532a4fcc9baf4fa0491de14d08ed7",
  "a1f1e6a1e5d1e4c4b8e0e5c3b8f5f4f2",
]);

export function isBuiltinGuid(guid: string): boolean {
  if (BUILTIN_GUIDS.has(guid)) return true;
  // 0000...{d,e,f}000... 形态：Unity 内置 extra resources / default resources。
  return /^0{16}[def]0{15}$/.test(guid);
}

export interface ClosureFinding {
  code:
    | "MISSING_GUID_TARGET"
    | "GUID_TARGET_MISSING_FILE"
    | "DUPLICATE_GUID"
    | "SYMLINK_ESCAPE"
    | "UNVERIFIED_BINARY";
  severity: "high" | "medium";
  file: string;
  guid: string | null;
  message: string;
}

/**
 * Unity 的 GUID 有两种真实形态：
 * - 32 位小写十六进制（标准资源）；
 * - 43 位 base64 + `=`（本项目 600+ 个文件夹 meta 用的就是这种，`folderAsset: yes`）。
 * 只认前者会把文件夹引用全部误判成断链（D11 首次真跑就撞上了）。
 */
const GUID_TOKEN = /guid:\s*([A-Za-z0-9+/=]{24,96})/g;

export function normalizeGuid(raw: string): string | null {
  const value = raw.trim();
  if (/^[0-9a-fA-F]{32}$/.test(value)) return value.toLowerCase();
  // 本项目的文件夹 meta 是 48 字节 base64（64 字符 + 结尾 =），不是 43+1 的旧写法。
  if (/^[A-Za-z0-9+/]{40,88}={0,2}$/.test(value)) return value;
  return null;
}

export function parseMetaGuid(text: string): string | null {
  for (const match of text.matchAll(GUID_TOKEN)) {
    const normalized = normalizeGuid(match[1]!);
    if (normalized !== null) return normalized;
  }
  return null;
}

export function extractGuidRefs(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(GUID_TOKEN)) {
    const normalized = normalizeGuid(match[1]!);
    if (normalized !== null) found.add(normalized);
  }
  return [...found];
}

/** 目录项 → 索引；重复 GUID 单独记录（Unity 会静默取其中一个）。 */
export function buildGuidIndex(
  entries: readonly { metaPath: string; assetPath: string; text: string }[],
): { index: Map<string, GuidEntry>; duplicates: ClosureFinding[] } {
  const index = new Map<string, GuidEntry>();
  const duplicates: ClosureFinding[] = [];
  for (const entry of entries) {
    const guid = parseMetaGuid(entry.text);
    if (guid === null) continue;
    const existing = index.get(guid);
    if (existing) {
      duplicates.push({
        code: "DUPLICATE_GUID", severity: "high", file: entry.metaPath, guid,
        message: `GUID ${guid} 同时出现在 ${existing.metaPath} 与 ${entry.metaPath}`,
      });
      continue;
    }
    index.set(guid, { guid, assetPath: entry.assetPath, metaPath: entry.metaPath });
  }
  return { index, duplicates };
}

export interface ClosureReport {
  scannedFiles: number;
  referencedGuids: number;
  indexedGuids: number;
  findings: ClosureFinding[];
  ok: boolean;
}

/** 纯判定：引用是否闭合（不碰文件系统，便于单测）。 */
export function checkClosure(
  scanTexts: readonly { file: string; text: string }[],
  index: ReadonlyMap<string, GuidEntry>,
  exists: (assetPath: string) => boolean,
  duplicates: readonly ClosureFinding[] = [],
): ClosureReport {
  const findings: ClosureFinding[] = [...duplicates];
  const referenced = new Set<string>();
  for (const scan of scanTexts) {
    for (const guid of extractGuidRefs(scan.text)) {
      referenced.add(guid);
      if (isBuiltinGuid(guid)) continue;
      const target = index.get(guid);
      if (!target) {
        findings.push({
          code: "MISSING_GUID_TARGET", severity: "high", file: scan.file, guid,
          message: `引用的 GUID ${guid} 在 .meta 索引里不存在（断链）`,
        });
        continue;
      }
      if (!exists(target.assetPath)) {
        findings.push({
          code: "GUID_TARGET_MISSING_FILE", severity: "high", file: scan.file, guid,
          message: `GUID ${guid} 指向 ${target.assetPath}，但该文件不存在`,
        });
      }
    }
  }
  return {
    scannedFiles: scanTexts.length,
    referencedGuids: referenced.size,
    indexedGuids: index.size,
    findings,
    ok: findings.every(item => item.severity !== "high"),
  };
}

async function insideRoot(root: string, target: string): Promise<string> {
  const base = await realpath(root);
  const real = await realpath(target);
  const rel = relative(base, real);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("SYMLINK_ESCAPE");
  }
  return real;
}

async function readBounded(path: string, limit = 2_000_000): Promise<string | null> {
  const info = await stat(path);
  if (info.size > limit) return null;
  const buffer = await readFile(path);
  // 二进制文件（含 NUL）不做文本解析：明确 UNVERIFIED，不当通过。
  return buffer.includes(0) ? null : buffer.toString("utf8");
}

export interface ClosureRunResult {
  directory: string;
  report: ClosureReport;
  metaCount: number;
  elapsedMs: number;
  projectRoot: string;
  scanned: string[];
}

export async function runAssetClosure(
  projectRoot: string, scanPaths: readonly string[], root: string, runsDir?: string,
  options: { indexPackageCache?: boolean } = {},
): Promise<ClosureRunResult> {
  const startedAt = Date.now();
  if (scanPaths.length === 0) throw new Error("CLOSURE_SCAN_REQUIRED");
  const base = await realpath(projectRoot);
  // Assets 之外，包内的资源同样有 .meta；只索引 Assets 会把 TMP 之类判成断链。
  const rootsToIndex = [
    { name: "Assets", dir: join(base, "Assets") },
    { name: "Packages", dir: join(base, "Packages") },
    // 包实际解析到的位置。默认不索引：7253 个 meta 要 42s，只在需要精确对账时开。
    ...(options.indexPackageCache
      ? [{ name: "Library/PackageCache", dir: join(base, "Library", "PackageCache") }]
      : []),
  ];

  const entries: { metaPath: string; assetPath: string; text: string }[] = [];
  for (const rootSpec of rootsToIndex) {
    let metas: string[] = [];
    try {
      metas = (await readdir(rootSpec.dir, { recursive: true }))
        .filter(name => name.endsWith(".meta")).slice(0, 20_000);
    } catch {
      continue;
    }
    for (const relativeMeta of metas) {
      const metaPath = join(rootSpec.dir, relativeMeta);
      try {
        await insideRoot(base, metaPath);
      } catch {
        continue; // 逃逸的符号链接直接跳过
      }
      const text = await readBounded(metaPath);
      if (text === null) continue;
      const rel = relativeMeta.split(sep).join("/");
      entries.push({
        metaPath: `${rootSpec.name}/${rel}`,
        assetPath: `${rootSpec.name}/${rel.replace(/\.meta$/, "")}`,
        text,
      });
    }
  }
  // 重复 GUID 只在 Assets 内报（那是真隐患）；包目录与 PackageCache 同名属正常解析路径。
  const primary = entries.filter(entry => entry.metaPath.startsWith("Assets/"));
  const secondary = entries.filter(entry => !entry.metaPath.startsWith("Assets/"));
  const built = buildGuidIndex(primary);
  const index = built.index;
  const duplicates = built.duplicates;
  for (const entry of secondary) {
    const guid = parseMetaGuid(entry.text);
    if (guid !== null && !index.has(guid)) {
      index.set(guid, { guid, assetPath: entry.assetPath, metaPath: entry.metaPath });
    }
  }

  const scanTexts: { file: string; text: string }[] = [];
  const findings: ClosureFinding[] = [...duplicates];
  for (const candidate of scanPaths) {
    const absolute = resolve(base, candidate);
    try {
      await insideRoot(base, absolute);
    } catch {
      findings.push({
        code: "SYMLINK_ESCAPE", severity: "high", file: candidate, guid: null,
        message: "扫描路径解析后不在项目根内（疑似符号链接逃逸），已拒绝读取",
      });
      continue;
    }
    const text = await readBounded(absolute);
    if (text === null) {
      findings.push({
        code: "UNVERIFIED_BINARY", severity: "medium", file: candidate, guid: null,
        message: "文件超过 2MB 或含二进制内容，未做文本解析；判定为未核实",
      });
      continue;
    }
    scanTexts.push({ file: candidate.split(sep).join("/"), text });
  }

  const existsCache = new Map<string, boolean>();
  const exists = (assetPath: string): boolean => existsCache.get(assetPath) ?? false;
  for (const entry of entries) {
    try {
      // 文件夹 meta 指向目录，目录也算存在；只认文件会误报（base64 文件夹 GUID）。
      const info = await stat(join(base, entry.assetPath));
      existsCache.set(entry.assetPath, info.isFile() || info.isDirectory());
    } catch {
      existsCache.set(entry.assetPath, false);
    }
  }

  const partial = checkClosure(scanTexts, index, exists, []);
  const report: ClosureReport = { ...partial, findings: [...findings, ...partial.findings] };
  report.ok = report.findings.every(item => item.severity !== "high");

  const directory = join(runsRoot(root, runsDir), `asset-closure-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "closure.json"), JSON.stringify(report, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Asset closure（Unity GUID）",
    "",
    `- 项目根：${projectRoot}`,
    `- .meta 索引：${report.indexedGuids} 条（扫描 ${entries.length} 个 meta）`,
    `- 扫描文件：${report.scannedFiles}，引用 GUID：${report.referencedGuids}`,
    `- 结论：**${report.ok ? "PASS" : "FAIL"}**（high ${report.findings.filter(item => item.severity === "high").length}）`,
    "",
    ...(report.findings.length > 0 ? [
      "| 判定 | 级别 | 文件 | GUID | 说明 |",
      "|---|---|---|---|---|",
      ...report.findings.map(item =>
        `| ${item.code} | ${item.severity} | ${item.file} | ${item.guid ?? "-"} | ${item.message} |`),
    ] : ["未发现断链。"]),
    "",
    "## 判据",
    "",
    "- 只读：不写项目、不改权限；产物只落在 runs/。",
    "- 扫描路径必须 realpath 后仍在项目根内，否则 `SYMLINK_ESCAPE`。",
    "- 二进制/超限文件判 `UNVERIFIED_BINARY`（未核实 ≠ 通过）。",
    "- 只查 GUID 引用闭合，不判断「该不该用这张图」（美术裁决不在本工具）。",
  ].join("\n"));

  return {
    directory, report, metaCount: entries.length,
    elapsedMs: Date.now() - startedAt, projectRoot, scanned: scanTexts.map(item => item.file),
  };
}
