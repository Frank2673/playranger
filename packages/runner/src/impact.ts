import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { sha256 } from "./artifact.ts";

/**
 * 影响图 / TIA（2026-11-10）。
 *
 * 回答的问题只有一个：**改这几个文件，哪些测试必须重跑、哪些契约必须重检？**
 *
 * 三条纪律：
 * 1. 图用 TypeScript 编译器扫，不用正则。正则扫不出的多行 import、`export * from`、
 *    type-only 子句，正是「以为选了其实没选」的来源，也就是漏选的来源。
 * 2. 静态看不到的边界（非字面量 dynamic import / require）显式记 UNRESOLVED，
 *    并拒绝宣称「漏选 = 0」。补边可以手写，压制不行。
 * 3. 运行期受影响 ≠ 类型检查受影响。type-only 边会让 tsc 连带失败，但不会让运行期
 *    测试需要重跑；两者分开报，避免用一个大数字吓人、也避免用小数字骗人。
 */

export const ImpactScopeSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  /** 覆盖了哪些根、为什么。少于 12 字视为没写。 */
  provenance: z.string().min(12).max(600),
  /** 产品代码根目录（相对仓库根）。会递归收集 .ts，跳过 node_modules/dist/runs。 */
  sources: z.array(z.string().min(1)).min(1).max(64),
  /** 测试根目录：其下 `*.test.ts` 才算测试。 */
  tests: z.array(z.string().min(1)).min(1).max(64),
  /** 资产契约等 JSON；只有自己声明了 `sources` 的才可被改动定位。 */
  contracts: z.array(z.string().min(1)).max(64).default([]),
  /** 每次都必须跑的测试（全局不变量）。必须真实存在，否则报错。 */
  alwaysRun: z.array(z.string().min(1)).max(64).default([]),
  /** 人工确认过的动态加载边：只补边，不压制 UNRESOLVED。 */
  dynamicEdges: z.array(z.object({
    from: z.string().min(1),
    to: z.string().min(1),
    reason: z.string().min(8).max(240),
  }).strict()).max(64).default([]),
}).strict();

export type ImpactScope = z.infer<typeof ImpactScopeSchema>;

export interface ImportEdge {
  from: string;
  to: string;
  typeOnly: boolean;
  line: number;
  dynamic: boolean;
}

export interface UnresolvedEdge {
  file: string;
  line: number;
  kind: string;
  detail: string;
}

export interface ImpactReport {
  version: "0.1";
  tool: "PlayRaanger";
  targetId: string;
  status: "resolved" | "unresolved";
  changed: string[];
  graph: { files: number; edges: number; tests: number; externalSpecifiers: number };
  runtime: { modules: number; tests: string[]; totalTests: number; ratio: number };
  compile: { modules: number };
  contracts: { path: string; targetId: string | null; impacted: boolean; reason: string }[];
  alwaysRun: string[];
  /** 静态看不到的边界；非空时不得宣称漏选 = 0。 */
  unresolved: UnresolvedEdge[];
  fullSuiteRequired: boolean;
  /** 这份结论覆盖不到的东西，写在报告里，不靠读者自己想到。 */
  limits: string[];
  elapsedMs: number;
  modelCalled: false;
  sourceModified: false;
}

const SKIP_DIRS = new Set(["node_modules", "dist", "runs", ".git", ".playraanger-local", ".playranger-local"]);
const toPosix = (value: string): string => value.split(sep).join("/");

const fail = (code: string): never => {
  throw new Error(code);
};

type TsModule = typeof import("typescript");
let tsCache: TsModule | null = null;

async function loadTypeScript(): Promise<TsModule> {
  if (tsCache) return tsCache;
  try {
    tsCache = await import("typescript");
    return tsCache;
  } catch {
    // typescript 是 devDependency：import 是开发/CI 期工具，缺它就明确报缺，不用半吊子正则顶替。
    return fail("IMPACT_TYPESCRIPT_MISSING");
  }
}

function isTypeOnlyImport(ts: TsModule, node: import("typescript").ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // `import "x"` 有副作用，是运行期边
  if (clause.isTypeOnly) return true;
  if (clause.name) return false; // 默认导入是值
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    return bindings.elements.length > 0 && bindings.elements.every(element => element.isTypeOnly);
  }
  return false; // 命名空间导入是值
}

interface ScanResult { edges: ImportEdge[]; unresolved: UnresolvedEdge[] }

function scanSource(ts: TsModule, file: string, text: string): ScanResult {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edges: ImportEdge[] = [];
  const unresolved: UnresolvedEdge[] = [];
  const lineOf = (node: import("typescript").Node): number =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const visit = (node: import("typescript").Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      edges.push({
        from: file, to: node.moduleSpecifier.text, typeOnly: isTypeOnlyImport(ts, node),
        line: lineOf(node), dynamic: false,
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      edges.push({
        from: file, to: node.moduleSpecifier.text, typeOnly: node.isTypeOnly,
        line: lineOf(node), dynamic: false,
      });
    } else if (ts.isImportEqualsDeclaration(node)
      && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
      edges.push({
        from: file, to: node.moduleReference.expression.text, typeOnly: false,
        line: lineOf(node), dynamic: false,
      });
    } else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const kind = node.expression.kind === ts.SyntaxKind.ImportKeyword ? "DYNAMIC_IMPORT" : "REQUIRE";
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument)) {
        edges.push({ from: file, to: argument.text, typeOnly: false, line: lineOf(node), dynamic: true });
      } else {
        unresolved.push({
          file, line: lineOf(node), kind,
          detail: "specifier 不是字符串字面量，静态分析看不到会加载哪个模块",
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { edges, unresolved };
}

async function walkTs(dir: string, out: string[]): Promise<void> {
  let entries: import("node:fs").Dirent[] = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walkTs(join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(join(dir, entry.name));
    }
  }
}

function resolveLocal(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null; // 裸 specifier = 外部包，不是本仓库的边
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function reverseOf(forward: Map<string, ImportEdge[]>, includeTypeOnly: boolean): Map<string, Set<string>> {
  const reverse = new Map<string, Set<string>>();
  for (const edges of forward.values()) {
    for (const edge of edges) {
      if (edge.typeOnly && !includeTypeOnly) continue;
      let set = reverse.get(edge.to);
      if (!set) { set = new Set(); reverse.set(edge.to, set); }
      set.add(edge.from);
    }
  }
  return reverse;
}

/** 从种子顺着 import 走：问「这个文件依赖了谁」。契约的间接触及要用这个方向。 */
function forwardClosure(seeds: string[], forward: Map<string, ImportEdge[]>): Set<string> {
  const seen = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const edge of forward.get(file) ?? []) if (!seen.has(edge.to)) queue.push(edge.to);
  }
  return seen;
}

function closure(seeds: string[], reverse: Map<string, Set<string>>): Set<string> {
  const seen = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const next of reverse.get(file) ?? []) if (!seen.has(next)) queue.push(next);
  }
  return seen;
}

export interface AssembledGraph {
  forward: Map<string, ImportEdge[]>;
  unresolved: UnresolvedEdge[];
  files: Set<string>;
  tests: Set<string>;
  externalSpecifiers: Set<string>;
}

/** 把 scope 声明的根扫成一张图。导出给测试直接校验边，不必每次都走 CLI。 */
export async function buildImpactGraph(root: string, rawScope: unknown): Promise<{
  scope: ImpactScope; graph: AssembledGraph;
}> {
  const scope = ImpactScopeSchema.parse(rawScope);
  const ts = await loadTypeScript();
  const files: string[] = [];
  for (const dir of scope.sources) await walkTs(resolve(root, dir), files);
  const testDirs: string[] = [];
  for (const dir of scope.tests) await walkTs(resolve(root, dir), testDirs);
  const tests = new Set(testDirs.filter(file => file.endsWith(".test.ts")));
  const forward = new Map<string, ImportEdge[]>();
  const unresolved: UnresolvedEdge[] = [];
  const externalSpecifiers = new Set<string>();
  for (const file of [...new Set([...files, ...tests])]) {
    let text: string;
    try { text = await readFile(file, "utf8"); } catch { continue; }
    const scanned = scanSource(ts, file, text);
    const resolved: ImportEdge[] = [];
    for (const edge of scanned.edges) {
      const target = resolveLocal(file, edge.to);
      if (target) { resolved.push({ ...edge, to: target }); continue; }
      if (edge.to.startsWith(".")) {
        // 相对路径却落不到盘上：要么文件被删了，要么扩展名特殊，静态说不清。
        unresolved.push({ file, line: edge.line, kind: "MISSING_MODULE", detail: `相对导入解析不到：${edge.to}` });
        continue;
      }
      externalSpecifiers.add(edge.to);
    }
    for (const item of scanned.unresolved) unresolved.push(item);
    forward.set(file, resolved);
  }
  for (const edge of scope.dynamicEdges) {
    const from = resolve(root, edge.from);
    const to = resolve(root, edge.to);
    if (!existsSync(from) || !existsSync(to)) fail("IMPACT_DYNAMIC_EDGE_INVALID");
    const list = forward.get(from) ?? [];
    list.push({ from, to, typeOnly: false, line: 0, dynamic: true });
    forward.set(from, list);
  }
  return {
    scope,
    graph: { forward, unresolved, files: new Set(files), tests, externalSpecifiers },
  };
}

/** 契约只按自己声明的 `sources` 定位；没写 sources 就如实说定位不了，不猜。 */
async function contractSources(root: string, path: string): Promise<{ sources: string[] | null; targetId: string | null }> {
  try {
    const parsed = JSON.parse(await readFile(resolve(root, path), "utf8")) as {
      sources?: unknown; targetId?: unknown;
    };
    const sources = Array.isArray(parsed.sources) && parsed.sources.every(item => typeof item === "string")
      ? (parsed.sources as string[]).map(item => resolve(root, item)) : null;
    return { sources, targetId: typeof parsed.targetId === "string" ? parsed.targetId : null };
  } catch {
    return { sources: null, targetId: null };
  }
}

export async function analyzeImpact(
  root: string, rawScope: unknown, changedInputs: string[],
): Promise<ImpactReport> {
  const started = performance.now();
  const { scope, graph } = await buildImpactGraph(root, rawScope);
  if (changedInputs.length === 0) fail("IMPACT_FILES_REQUIRED");

  const contractFacts = await Promise.all(scope.contracts.map(async path => ({
    path, ...(await contractSources(root, path)),
  })));
  const contractPaths = new Set(contractFacts.map(item => resolve(root, item.path)));
  const changed = changedInputs.map(input => {
    const absolute = resolve(root, input);
    if (!existsSync(absolute)) fail("IMPACT_UNKNOWN_FILE");
    if (!graph.files.has(absolute) && !graph.tests.has(absolute) && !contractPaths.has(absolute)) {
      // 不在图里也不是契约：静默忽略会让「我改了 A 它说没影响」变成假结论。
      fail("IMPACT_UNKNOWN_FILE");
    }
    return absolute;
  });

  const compileReverse = reverseOf(graph.forward, true);
  const runtimeReverse = reverseOf(graph.forward, false);
  const compileImpacted = closure(changed, compileReverse);
  const runtimeImpacted = closure(changed, runtimeReverse);

  const selected = [...graph.tests].filter(file => runtimeImpacted.has(file)).sort();
  const alwaysRun = scope.alwaysRun.map(path => resolve(root, path));
  for (const path of alwaysRun) if (!existsSync(path)) fail("IMPACT_ALWAYS_RUN_MISSING");
  const allSelected = [...new Set([...selected, ...alwaysRun])].sort();
  const totalTests = graph.tests.size;

  const contracts = contractFacts.map(item => {
    if (item.sources === null) {
      return { path: item.path, targetId: item.targetId, impacted: false, reason: "契约没有声明 sources，无法按改动定位" };
    }
    if (changed.includes(resolve(root, item.path))) {
      return { path: item.path, targetId: item.targetId, impacted: true, reason: "契约文件本身被改动" };
    }
    const directly = item.sources.filter(source => changed.includes(source));
    if (directly.length > 0) {
      return {
        path: item.path, targetId: item.targetId, impacted: true,
        reason: `契约 source 直接被改：${directly.map(file => toPosix(relative(root, file))).join("、")}`,
      };
    }
    const via = [...forwardClosure(item.sources, graph.forward)].filter(file => changed.includes(file));
    if (via.length > 0) {
      return {
        path: item.path, targetId: item.targetId, impacted: false,
        reason: `只经依赖间接触及（${via.map(file => toPosix(relative(root, file))).join("、")}），契约扫描的文本未变`,
      };
    }
    return { path: item.path, targetId: item.targetId, impacted: false, reason: "契约 source 不在此次改动的影响闭包内" };
  });

  let edgeCount = 0;
  for (const edges of graph.forward.values()) edgeCount += edges.length;
  const status = graph.unresolved.length > 0 ? "unresolved" : "resolved";

  return {
    version: "0.1",
    tool: "PlayRaanger",
    targetId: scope.targetId,
    status,
    changed: changed.map(file => toPosix(relative(root, file))),
    graph: {
      files: graph.files.size,
      edges: edgeCount,
      tests: totalTests,
      externalSpecifiers: graph.externalSpecifiers.size,
    },
    runtime: {
      modules: [...runtimeImpacted].filter(file => graph.files.has(file)).length,
      tests: allSelected.map(file => toPosix(relative(root, file))),
      totalTests,
      ratio: Math.round((allSelected.length / Math.max(1, totalTests)) * 1000) / 10,
    },
    compile: { modules: [...compileImpacted].filter(file => !graph.tests.has(file)).length },
    contracts,
    alwaysRun: alwaysRun.map(file => toPosix(relative(root, file))),
    unresolved: graph.unresolved,
    fullSuiteRequired: graph.unresolved.length > 0,
    limits: [
      "只认静态 import/export/require；字符串拼出来的模块名、配置驱动的加载器看不见",
      "裸 specifier 视为外部包，不展开 node_modules 内部依赖",
      "运行期测试选择不含覆盖率反馈：动态调用（反射/事件表）造成的隐式依赖看不到",
      "契约只按自身 sources 定位；sources 之外的文件改动不会让它重跑",
    ],
    elapsedMs: Math.round(performance.now() - started),
    modelCalled: false,
    sourceModified: false,
  };
}

export async function runImpact(
  runsRoot: string, root: string, rawScope: unknown, changed: string[],
): Promise<{ directory: string; report: ImpactReport }> {
  const report = await analyzeImpact(root, rawScope, changed);
  const directory = join(runsRoot, `impact-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const body = JSON.stringify(report, null, 2);
  await writeFile(join(directory, "report.json"), body, { flag: "wx" });
  await writeFile(join(directory, "report.sha256"), `${sha256(body)}\n`, { flag: "wx" });
  await writeFile(join(directory, "report.md"), impactMarkdown(report), { flag: "wx" });
  return { directory, report };
}

export function impactSummaryLine(report: ImpactReport): string {
  const head = `影响面 ${report.targetId}：改动 ${report.changed.length} 个文件；`
    + `运行期测试 ${report.runtime.tests.length}/${report.runtime.totalTests}（${report.runtime.ratio.toFixed(1)}%），`
    + `运行期模块 ${report.runtime.modules} 个，类型检查 ${report.compile.modules} 个；`
    + `契约需重跑 ${report.contracts.filter(item => item.impacted).length} 个`;
  if (report.unresolved.length > 0) {
    return `${head} —— 有 ${report.unresolved.length} 处静态看不到，必须跑全量，不宣称漏选 = 0`;
  }
  return `${head} —— 静态闭包完整`;
}

export function impactMarkdown(report: ImpactReport): string {
  const lines = [
    `# 影响图 / TIA ${report.targetId}`,
    "",
    `- 结论：**${report.status}**`,
    `- ${impactSummaryLine(report)}`,
    `- 图规模：${report.graph.files} 个模块、${report.graph.edges} 条边、${report.graph.tests} 个测试、`
      + `${report.graph.externalSpecifiers} 个外部包`,
    "",
    "## 改动",
    "",
    ...report.changed.map(file => `- ${file}`),
    "",
    "## 必须重跑的测试",
    "",
    ...(report.runtime.tests.length > 0 ? report.runtime.tests.map(file => `- ${file}`) : ["- （无）"]),
  ];
  if (report.alwaysRun.length > 0) {
    lines.push("", "必跑集合（人工声明）：", ...report.alwaysRun.map(file => `- ${file}`));
  }
  lines.push("", "## 契约", "");
  for (const item of report.contracts) {
    lines.push(`- [${item.impacted ? "重跑" : "不重跑"}] ${item.path}：${item.reason}`);
  }
  if (report.unresolved.length > 0) {
    lines.push("", "## 静态看不到的边界", "");
    for (const item of report.unresolved.slice(0, 30)) {
      lines.push(`- ${toPosix(item.file)}:${item.line} ${item.kind} —— ${item.detail}`);
    }
    lines.push("", "非空即不得宣称「漏选 = 0」：本次只能给出全量跑的建议。");
  }
  lines.push("", "## 这份结论覆盖不到什么", "", ...report.limits.map(item => `- ${item}`));
  lines.push("", "模型调用：0；未修改任何源码。", "");
  return lines.join("\n");
}
