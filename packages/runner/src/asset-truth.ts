import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { join, resolve, relative } from "node:path";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { canonical } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";
import { assertInside } from "./paths.ts";
import {
  AssetContractSchema, assetContractHash, type AssetContract, type AssetEngineSchema, type AssetObject,
} from "./asset-contract.ts";

/**
 * C8 资产真值检查（2026-11-10）。全程确定性，不调用任何模型——这正是反幻觉的要点：
 * 「这里是方块」必须是可自动判定的事实，不是审美意见。
 *
 * 判据链：契约声明 → 源码锚点定位 → 最近一次绘制调用分类 → 纹理解析 → 磁盘存在 →
 * 内容哈希 → 构建产物清单。任何一环断了都 FAIL，绝不静默通过。
 */

export type AssetEngine = z.infer<typeof AssetEngineSchema>;

/** 单个源码文件的扫描上限；超过就拒绝，避免把打包产物当源码扫。 */
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

const GRAPHICS_PRIMITIVES = [
  "fillRect", "fillRoundedRect", "strokeRect", "strokeRoundedRect",
  "fillCircle", "strokeCircle", "fillEllipse", "strokeEllipse",
  "fillTriangle", "strokeTriangle", "lineBetween", "lineTo", "moveTo",
  "fillPoints", "strokePoints", "fillPath", "strokePath", "fillShape", "strokeShape",
] as const;

const FACTORY_PRIMITIVES = ["rectangle", "circle", "triangle", "ellipse", "polygon", "line"] as const;

const CANVAS2D_PRIMITIVES = ["fillRect", "strokeRect", "beginPath", "arc", "moveTo", "lineTo", "fill", "stroke", "drawImage"] as const;

const ASSET_EXTENSION = /\.(?:png|jpe?g|svg|webp|gif|bmp|tga|ktx2|dds|fbx|glb|gltf|obj|mp3|ogg|wav|flac|ttf|otf|woff2?)(?:["'`\s)\],;]|$)/i;

/** 每种引擎的三类正则：注册资产、引用资产、直接画图元。 */
const ENGINE_PATTERNS: Record<AssetEngine, {
  load: RegExp[]; asset: RegExp[]; primitive: RegExp[];
}> = {
  phaser: {
    load: [/\bload\.(?:image|spritesheet|atlas|atlasXML|svg|texture|audio|glsl|tilemapTiledJSON|bitmapFont|font|video|html)\s*\(/],
    asset: [/\badd\.(?:image|sprite|tileSprite|bitmapText|mesh|shader)\s*\(/],
    primitive: [
      new RegExp(`\\b(?:${GRAPHICS_PRIMITIVES.join("|")})\\s*\\(`),
      new RegExp(`\\badd\\.(?:${FACTORY_PRIMITIVES.join("|")})\\s*\\(`),
    ],
  },
  pixi: {
    load: [/\bAssets\.load\s*\(/, /\bTexture\.from\s*\(/],
    asset: [/\bSprite\.from\s*\(/, /\bnew\s+(?:PIXI\.)?Sprite\s*\(/, /\bnew\s+(?:PIXI\.)?AnimatedSprite\s*\(/],
    primitive: [
      new RegExp(`\\b(?:${GRAPHICS_PRIMITIVES.join("|")})\\s*\\(`),
      /\bdraw(?:Rect|RoundedRect|Circle|Ellipse|Polygon|Shape)\s*\(/,
      /\bbeginFill\s*\(/,
    ],
  },
  dom: {
    load: [],
    asset: [/<img\b[^>]*\bsrc\s*=/i, /\bsrc\s*=\s*["'`]/, /\burl\(\s*["']?[^)"']*\.(?:png|jpe?g|svg|webp|gif)/i, /\bnew\s+Image\s*\(/],
    primitive: [
      new RegExp(`\\b(?:${CANVAS2D_PRIMITIVES.filter(name => name !== "drawImage").join("|")})\\s*\\(`),
      new RegExp(`\\b(?:${GRAPHICS_PRIMITIVES.join("|")})\\s*\\(`),
    ],
  },
  generic: {
    load: [],
    asset: [ASSET_EXTENSION],
    primitive: [
      new RegExp(`\\b(?:${[...GRAPHICS_PRIMITIVES, ...CANVAS2D_PRIMITIVES.filter(name => name !== "drawImage")].join("|")})\\s*\\(`),
      new RegExp(`\\badd\\.(?:${FACTORY_PRIMITIVES.join("|")})\\s*\\(`),
      /\bCreatePrimitive\s*\(/,
      /\bBasicShapes\b/,
    ],
  },
};

export interface RenderCall {
  file: string;
  /** 1 基行号。 */
  line: number;
  lane: "load" | "asset" | "primitive";
  call: string;
  /** asset/load 调用里解析出的纹理 key；非字面量时为 null。 */
  textureKey: string | null;
  /** load 调用里解析出的服务端路径；非字面量时为 null。 */
  servedPath: string | null;
  text: string;
}

/** 从 `(` 起做括号配对与顶层逗号切分；字符串内的括号和逗号不算。 */
function callArguments(text: string, openParen: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | null = null;
  for (let index = openParen; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== null) {
      current += char;
      if (char === quote && text[index - 1] !== "\\") quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") { quote = char; current += char; continue; }
    if (char === "(") { depth++; if (depth === 1) continue; current += char; continue; }
    if (char === ")") {
      depth--;
      if (depth === 0) { args.push(current); return args.map(item => item.trim()); }
      current += char;
      continue;
    }
    if (char === "," && depth === 1) { args.push(current); current = ""; continue; }
    current += char;
  }
  return args.map(item => item.trim());
}

function literalString(argument: string | undefined): string | null {
  if (argument === undefined) return null;
  const match = /^(['"`])([^'"`]*)\1$/.exec(argument.trim());
  return match ? (match[2] ?? null) : null;
}

/** 逐行扫描一个源文件，产出全部注册/引用/图元调用。 */
export function scanSource(file: string, text: string, engine: AssetEngine): RenderCall[] {
  const patterns = ENGINE_PATTERNS[engine];
  const calls: RenderCall[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const lineText = lines[index]!;
    const line = index + 1;
    // 一行里可能同时出现多个调用（如 `fillRect(...).fillRect(...)`），所以每类都扫全部匹配。
    for (const lane of ["load", "asset", "primitive"] as const) {
      for (const pattern of patterns[lane]) {
        const global = new RegExp(pattern.source, "g");
        let match: RegExpExecArray | null;
        while ((match = global.exec(lineText)) !== null) {
          const openParen = lineText.indexOf("(", match.index);
          const args = openParen >= 0 ? callArguments(lineText, openParen) : [];
          const call = match[0].replace(/\s*\($/, "");
          if (lane === "load") {
            calls.push({ file, line, lane, call, textureKey: literalString(args[0]),
              servedPath: literalString(args[1]), text: lineText.trim().slice(0, 240) });
          } else if (lane === "asset") {
            // Phaser 的 key 在第 3 个参数；Sprite.from / url() 在第 1 个。两种都试。
            const key = literalString(args[2]) ?? literalString(args[0]);
            calls.push({ file, line, lane, call, textureKey: key, servedPath: null,
              text: lineText.trim().slice(0, 240) });
          } else {
            calls.push({ file, line, lane, call, textureKey: null, servedPath: null,
              text: lineText.trim().slice(0, 240) });
          }
          if (match.index === global.lastIndex) global.lastIndex++;
        }
      }
    }
  }
  return calls.sort((left, right) => left.line - right.line);
}

/** 服务端路径 `/assets/x.svg` → 项目内相对磁盘路径 `public/assets/x.svg`。 */
export function servedToDiskPath(publicDir: string, served: string): string | null {
  if (!served.startsWith("/")) return null;
  const trimmed = served.slice(1).split("/").filter(part => part !== "");
  if (trimmed.length === 0 || trimmed.some(part => part === ".." || part === ".")) return null;
  return [publicDir, ...trimmed].join("/");
}

// ------------------------------------------------------------------ 台账 Schema

export const AssetVerdictSchema = z.enum([
  /** 契约要求美术，且确实解析到了存在的资产文件。 */
  "WIRED",
  /** 有美术，但同一窗口里还混着图元绘制；契约已满足，图元另记。 */
  "WIRED_WITH_PRIMITIVES",
  /** 契约要求美术，实际最近一次绘制是代码直接画的图元 —— C8 根因 #1。 */
  "PRIMITIVE_INSTEAD_OF_ART",
  /** 引用了一个从未注册的纹理 key —— 静默回退成方块，C8 根因 #4。 */
  "UNRESOLVED_TEXTURE_KEY",
  /** 注册了路径，但磁盘上没有这个文件。 */
  "MISSING_ASSET_FILE",
  /** 源码/静态目录里有，构建产物里没有 —— 「编辑器正常、发布方块」，C8 根因 #3。 */
  "MISSING_FROM_BUILD",
  /** 内容与契约钉死的 sha256 不符。 */
  "ASSET_HASH_MISMATCH",
  /** 解析到的资产与契约钉死的路径不是同一个。 */
  "ASSET_PATH_MISMATCH",
  /** 锚点在源码里一次都没命中：无法验证，绝不静默通过。 */
  "ANCHOR_NOT_FOUND",
  /** 锚点命中了，但窗口内没有任何绘制调用：同样无法验证。 */
  "RENDER_CALL_NOT_FOUND",
  /**
   * 代码级接线成立（key 已注册），但文件存在性无法核实——契约没给 publicDir，
   * 或注册路径不是字面量。这不是「资产缺失」，工具不把「查不了」写成「坏了」。
   */
  "EXISTENCE_UNVERIFIED",
  /** 契约声明「这里就是要图元」——设计意图，不判红。 */
  "PRIMITIVE_BY_DESIGN",
  /** 契约声明只出文字，实际也没有图。 */
  "TEXT_ONLY_OK",
  /** 可选资产，实际没有。 */
  "OPTIONAL_ABSENT",
  /** 可选资产，实际有。 */
  "OPTIONAL_PRESENT",
]);
export type AssetVerdict = z.infer<typeof AssetVerdictSchema>;

/** 契约违反类判定：这些一律 FAIL，不得降级为 WARN。 */
export const CONTRACT_VIOLATIONS: readonly AssetVerdict[] = [
  "PRIMITIVE_INSTEAD_OF_ART", "UNRESOLVED_TEXTURE_KEY", "MISSING_ASSET_FILE",
  "MISSING_FROM_BUILD", "ASSET_HASH_MISMATCH", "ASSET_PATH_MISMATCH",
  "ANCHOR_NOT_FOUND", "RENDER_CALL_NOT_FOUND",
];

/** 判定不了但没有证据说它坏：不算契约违反，也不能当通过。 */
export const UNVERIFIED_VERDICTS: readonly AssetVerdict[] = ["EXISTENCE_UNVERIFIED"];

export const AssetFindingSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,60}$/),
  severity: z.enum(["high", "medium", "info"]),
  objectId: z.string().max(80),
  location: z.string().max(240),
  observed: z.string().min(1).max(1000),
  expected: z.string().min(1).max(500),
  methods: z.array(z.string().min(1).max(300)).min(1).max(3),
  rootCauseConfirmed: z.literal(false),
}).strict();
export type AssetFinding = z.infer<typeof AssetFindingSchema>;

export const AssetLedgerRowSchema = z.object({
  objectId: z.string().max(80),
  requires: z.enum(["asset", "primitive-by-design", "text-only", "optional"]),
  kind: z.string().max(40).nullable(),
  verdict: AssetVerdictSchema,
  /** 契约违反 = true；产品立场：不降级。 */
  contractViolated: z.boolean(),
  anchors: z.array(z.string().max(120)),
  anchorHits: z.array(z.object({
    file: z.string().max(240), line: z.number().int().min(1), anchor: z.string().max(120),
  }).strict()).max(40),
  nearestCall: z.object({
    file: z.string().max(240), line: z.number().int().min(1), lane: z.enum(["load", "asset", "primitive"]),
    call: z.string().max(120), textureKey: z.string().max(120).nullable(),
  }).strict().nullable(),
  windowAssetCalls: z.number().int().min(0),
  windowPrimitiveCalls: z.number().int().min(0),
  resolvedAsset: z.object({
    servedPath: z.string().max(240),
    diskPath: z.string().max(240),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().min(0),
    inBuild: z.boolean().nullable(),
    registeredBy: z.string().max(240).nullable(),
  }).strict().nullable(),
  sourceRefs: z.array(z.string().max(240)).max(40),
  conclusion: z.string().min(1).max(600),
  methods: z.array(z.string().max(300)).max(3),
}).strict();
export type AssetLedgerRow = z.infer<typeof AssetLedgerRowSchema>;

export const AssetGroundingSchema = z.object({
  /** T1：observe() 是否为该 objectId 返回稳定 id（按契约声明核实）。 */
  nameLevel: z.array(z.object({
    objectId: z.string().max(80), grounded: z.boolean(),
  }).strict()).max(200),
  nameLevelCoverage: z.number().min(0).max(1),
  /** T2 / T3：工具侧事实——本机没有适配器就是 false，与契约声明分开记。 */
  screenLevel: z.object({ declared: z.boolean(), available: z.literal(false), reason: z.string().max(400) }).strict(),
  engineLevel: z.object({ declared: z.boolean(), available: z.literal(false), reason: z.string().max(400) }).strict(),
  /** 接地道是否被显式叫停（§4.7：不得从像素猜对象）。 */
  halted: z.boolean(),
}).strict();
export type AssetGrounding = z.infer<typeof AssetGroundingSchema>;

export const AssetTruthLedgerSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().max(80),
  targetKind: z.enum(["external-game", "test-fixture", "tool-self-test"]),
  engine: z.string().max(20),
  createdAt: z.string().max(40),
  contractSha256: z.string().regex(/^[a-f0-9]{64}$/),
  projectRoot: z.string().max(240),
  status: z.enum(["wired", "unverified", "issues-found"]),
  summary: z.object({
    objects: z.number().int().min(0),
    wired: z.number().int().min(0),
    contractViolations: z.number().int().min(0),
    /** 判定不了但没有证据说它坏；既不算通过也不算违反。 */
    unverified: z.number().int().min(0),
    declaredPrimitive: z.number().int().min(0),
    findings: z.number().int().min(0),
    high: z.number().int().min(0),
  }).strict(),
  rows: z.array(AssetLedgerRowSchema).max(200),
  grounding: AssetGroundingSchema,
  findings: z.array(AssetFindingSchema).max(400),
  comparison: z.object({
    comparable: z.boolean(),
    reason: z.string().max(400).nullable(),
    degraded: z.array(z.object({
      objectId: z.string().max(80), from: AssetVerdictSchema, to: AssetVerdictSchema,
    }).strict()).max(200),
    improved: z.array(z.object({
      objectId: z.string().max(80), from: AssetVerdictSchema, to: AssetVerdictSchema,
    }).strict()).max(200),
    added: z.array(z.string().max(80)).max(200),
    removed: z.array(z.string().max(80)).max(200),
  }).strict().nullable(),
  elapsedMs: z.number().int().min(0),
}).strict();
export type AssetTruthLedger = z.infer<typeof AssetTruthLedgerSchema>;

// ------------------------------------------------------------------ 检查

export interface AssetTruthOptions {
  /** 仓库根；契约里的相对路径都以它为基准。 */
  root: string;
  baseline?: AssetTruthLedger;
}

const WINDOW_AMBIGUOUS = "ANCHOR_WINDOW_AMBIGUOUS";

function fingerprintOf(targetId: string, code: string, objectId: string, location: string): string {
  return sha256(canonical({ targetId, code, objectId, location }));
}

async function fileFacts(path: string): Promise<{ bytes: number; sha256: string } | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    const buffer = await readFile(path);
    return { bytes: buffer.byteLength, sha256: sha256(buffer) };
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

export async function checkAssetTruth(rawContract: unknown, options: AssetTruthOptions): Promise<AssetTruthLedger> {
  const started = Date.now();
  const contract = AssetContractSchema.parse(rawContract);
  const { root } = options;
  const projectRoot = resolve(root);

  const findings: AssetFinding[] = [];
  const seen = new Set<string>();
  const add = (code: string, severity: AssetFinding["severity"], objectId: string, location: string,
    observed: string, expected: string, methods: string[]): void => {
    const fingerprint = fingerprintOf(contract.targetId, code, objectId, location);
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);
    findings.push({ fingerprint, code, severity, objectId, location, observed, expected,
      methods: methods.slice(0, 3), rootCauseConfirmed: false });
  };

  // 1) 读源码。显式列出、限定在仓库内、限制体积；不递归扫全项目。
  const sources: { path: string; text: string; calls: RenderCall[] }[] = [];
  for (const declared of contract.sources) {
    const absolute = resolve(projectRoot, declared);
    assertInside(projectRoot, absolute);
    let info;
    try { info = await stat(absolute); } catch { info = null; }
    if (!info || !info.isFile()) {
      add("SOURCE_NOT_FOUND", "high", "*", declared, `契约列出的渲染源码不存在：${declared}`,
        "契约里 sources 的每个路径都要真实存在。",
        ["核对路径是否随重构移动过", "用仓库内相对路径，不要用绝对路径"]);
      continue;
    }
    if (info.size > MAX_SOURCE_BYTES) {
      add("SOURCE_TOO_LARGE", "medium", "*", declared,
        `${declared} 有 ${info.size} 字节，超过单文件上限 ${MAX_SOURCE_BYTES} 字节；可能是打包产物而不是源码。`,
        "被扫描的应是手写渲染源码。",
        ["改指到 src/ 下的源文件", "确认不是 dist/ 里的 bundle"]);
      continue;
    }
    const text = await readFile(absolute, "utf8");
    sources.push({ path: declared, text, calls: scanSource(declared, text, contract.engine) });
  }

  // 2) 全局注册表：纹理 key → 服务端路径。preload() 通常在绘制区之外，所以必须全局看。
  const registry = new Map<string, { servedPath: string; registeredBy: string }>();
  const registrations = new Map<string, { servedPath: string; at: string }[]>();
  for (const source of sources) {
    for (const call of source.calls) {
      if (call.lane !== "load" || !call.textureKey) continue;
      // key 是变量或路径不是字面量时用空串占位：表示「注册了但静态解析不到路径」。
      const served = call.servedPath ?? "";
      const at = `${call.file}:${call.line}`;
      const seen = registrations.get(call.textureKey) ?? [];
      seen.push({ servedPath: served, at });
      registrations.set(call.textureKey, seen);
      // 后注册覆盖前注册是 Phaser 的真实行为；台账按实际生效的那一条解析，不假装是第一条。
      registry.set(call.textureKey, { servedPath: served, registeredBy: at });
    }
  }
  for (const [key, entries] of registrations) {
    if (new Set(entries.map(entry => entry.servedPath)).size <= 1) continue;
    add("DUPLICATE_TEXTURE_KEY", "high", "*", entries.map(entry => entry.at).join(","),
      `纹理 key "${key}" 被注册了 ${entries.length} 次且路径不同：${entries.map(entry => `${entry.at}→${entry.servedPath || "(非字面量)"}`).join("；")}。后者静默覆盖前者，接到的是哪张图取决于注册顺序。`,
      "一个纹理 key 只能注册一次。",
      ["删掉多余的那次注册", "或给不同资产用不同 key", "确认最终生效的是不是你要的那张图"]);
  }

  // 3) 逐对象判定。
  const window = contract.anchorWindowLines;
  const rows: AssetLedgerRow[] = [];
  for (const object of contract.objects) {
    rows.push(await judgeObject(object, contract, sources, registry, projectRoot, window, add));
  }

  // 4) 接地道。工具侧事实：T2/T3 适配器不存在，所以永远 false；声明了 true 就是不可核实的声明。
  const nameLevel = contract.objects.map(object => ({
    objectId: object.objectId,
    grounded: contract.grounding.nameLevelIds.includes(object.objectId),
  }));
  const groundedCount = nameLevel.filter(item => item.grounded).length;
  const screenReason = "本机没有截图坐标→对象的适配器（T2 需要引擎侧射线/canvas 命中钩子）；不从像素猜对象。";
  const engineReason = "本机没有引擎远端适配器（T3 = Unity MCP / Unreal Remote Control / Godot remote）；未接入即视为不可用。";
  if (contract.grounding.screenLevel) {
    add("GROUNDING_DECLARED_UNVERIFIABLE", "high", "*", "grounding.screenLevel",
      "契约声明具备 T2 屏幕接地，但工具侧没有对应适配器，无法核实。",
      "声明的能力必须能被工具核实；否则显式输出 GROUNDING_UNAVAILABLE。",
      ["把 grounding.screenLevel 改成 false", "或先接入引擎侧命中适配器再声明"]);
  }
  if (contract.grounding.engineLevel) {
    add("GROUNDING_DECLARED_UNVERIFIABLE", "high", "*", "grounding.engineLevel",
      "契约声明具备 T3 引擎接地，但工具侧没有对应适配器，无法核实。",
      "声明的能力必须能被工具核实；否则显式输出 GROUNDING_UNAVAILABLE。",
      ["把 grounding.engineLevel 改成 false", "或先接入 Unity MCP / Unreal Remote Control 再声明"]);
  }
  const ungrounded = nameLevel.filter(item => !item.grounded).map(item => item.objectId);
  add("GROUNDING_UNAVAILABLE", contract.grounding.screenLevel || contract.grounding.engineLevel ? "high" : "info",
    "*", "grounding",
    `T2/T3 接地不可用；T1 名字接地覆盖 ${groundedCount}/${nameLevel.length}` +
    (ungrounded.length > 0 ? `，未接地对象：${ungrounded.slice(0, 12).join(", ")}${ungrounded.length > 12 ? " …" : ""}` : "") +
    "。「指哪打哪」这条道已停止，工具不会从截图像素猜对象。",
    "无接地能力时显式输出 GROUNDING_UNAVAILABLE 并停止。",
    ["要按名字验收美术，先让 observe() 为每个可渲染体返回稳定 objectId",
      "要按截图坐标锁定对象，需要接入 T2/T3 适配器",
      "在没有接地前，用 anchors 显式声明绘制区，不要让工具猜"]);

  const grounding: AssetGrounding = {
    nameLevel,
    nameLevelCoverage: nameLevel.length === 0 ? 0 : groundedCount / nameLevel.length,
    screenLevel: { declared: contract.grounding.screenLevel, available: false, reason: screenReason },
    engineLevel: { declared: contract.grounding.engineLevel, available: false, reason: engineReason },
    halted: true,
  };

  // 5) 未接线的资产声明（info）：契约钉了 assetPath，但没有任何对象解析到它。
  const referenced = new Set(rows.flatMap(row => row.resolvedAsset ? [row.resolvedAsset.diskPath] : []));
  for (const object of contract.objects) {
    if (object.assetPath && !referenced.has(object.assetPath)) {
      add("ASSET_DECLARED_UNUSED", "info", object.objectId, object.assetPath,
        `契约钉了 ${object.assetPath}，但该对象最终没有解析到这个文件。`,
        "钉死的路径应当就是实际解析到的路径。",
        ["核对 preload/load 里的路径写法", "若该对象本就无美术，把 requires 改成 primitive-by-design"]);
    }
  }

  const violations = rows.filter(row => row.contractViolated);
  const unverified = rows.filter(row => UNVERIFIED_VERDICTS.includes(row.verdict));
  const high = findings.filter(finding => finding.severity === "high").length;
  // 「查不了」既不是通过也不是违反，单独成一档：否则 wired 会变成过度宣称。
  const status: AssetTruthLedger["status"] = violations.length > 0 || high > 0 ? "issues-found"
    : unverified.length > 0 ? "unverified" : "wired";
  const ledger: AssetTruthLedger = {
    version: "0.1",
    targetId: contract.targetId,
    targetKind: contract.targetKind,
    engine: contract.engine,
    createdAt: new Date().toISOString(),
    contractSha256: assetContractHash(contract),
    projectRoot: relative(resolve(root, ".."), projectRoot) || ".",
    status,
    summary: {
      objects: rows.length,
      wired: rows.filter(row => row.verdict === "WIRED" || row.verdict === "WIRED_WITH_PRIMITIVES").length,
      contractViolations: violations.length,
      unverified: unverified.length,
      declaredPrimitive: rows.filter(row => row.verdict === "PRIMITIVE_BY_DESIGN").length,
      findings: findings.length,
      high,
    },
    rows,
    grounding,
    findings,
    comparison: null,
    elapsedMs: Date.now() - started,
  };

  if (options.baseline) {
    ledger.comparison = compareAssetLedgers(ledger, options.baseline);
    for (const item of ledger.comparison.degraded) {
      add("ASSET_DEGRADED", "high", item.objectId, "ledger-diff",
        `同一契约下，${item.objectId} 从基线的 ${item.from} 退化成 ${item.to}。`,
        "已接线的对象不得退化成占位。",
        ["对比基线台账里该对象的 nearestCall 与 resolvedAsset", "检查最近的改动是否把 add.image 换成了 graphics 绘制"]);
    }
    ledger.findings = findings;
    ledger.summary.findings = findings.length;
    ledger.summary.high = findings.filter(finding => finding.severity === "high").length;
    if (ledger.summary.high > 0) ledger.status = "issues-found";
  }

  return AssetTruthLedgerSchema.parse(ledger);
}

/** 单个对象走完整判据链，给出台账一行。 */
async function judgeObject(
  object: AssetObject,
  contract: AssetContract,
  sources: { path: string; text: string; calls: RenderCall[] }[],
  registry: Map<string, { servedPath: string; registeredBy: string }>,
  projectRoot: string,
  window: number,
  add: (code: string, severity: AssetFinding["severity"], objectId: string, location: string,
    observed: string, expected: string, methods: string[]) => void,
): Promise<AssetLedgerRow> {
  const lines = new Map<string, string[]>();
  for (const source of sources) lines.set(source.path, source.text.split(/\r?\n/));

  // 锚点命中：字面匹配，不做模糊；没命中就是没命中。
  const anchorHits: AssetLedgerRow["anchorHits"] = [];
  for (const source of sources) {
    const fileLines = lines.get(source.path)!;
    for (let index = 0; index < fileLines.length; index++) {
      const text = fileLines[index]!;
      for (const anchor of object.anchors) {
        if (text.includes(anchor)) anchorHits.push({ file: source.path, line: index + 1, anchor });
      }
    }
  }

  const base: Omit<AssetLedgerRow, "verdict" | "contractViolated" | "conclusion" | "methods" |
    "nearestCall" | "windowAssetCalls" | "windowPrimitiveCalls" | "resolvedAsset" | "sourceRefs"> = {
    objectId: object.objectId, requires: object.requires, kind: object.kind ?? null, anchors: object.anchors,
    anchorHits: anchorHits.slice(0, 40),
  };

  const fail = (verdict: AssetVerdict, conclusion: string, methods: string[],
    extra?: Partial<AssetLedgerRow>): AssetLedgerRow => ({
    ...base, verdict, contractViolated: true, nearestCall: extra?.nearestCall ?? null,
    windowAssetCalls: extra?.windowAssetCalls ?? 0, windowPrimitiveCalls: extra?.windowPrimitiveCalls ?? 0,
    resolvedAsset: extra?.resolvedAsset ?? null, sourceRefs: extra?.sourceRefs ?? [],
    conclusion, methods: methods.slice(0, 3),
  });
  const pass = (verdict: AssetVerdict, conclusion: string, methods: string[],
    extra?: Partial<AssetLedgerRow>): AssetLedgerRow => ({
    ...base, verdict, contractViolated: false, nearestCall: extra?.nearestCall ?? null,
    windowAssetCalls: extra?.windowAssetCalls ?? 0, windowPrimitiveCalls: extra?.windowPrimitiveCalls ?? 0,
    resolvedAsset: extra?.resolvedAsset ?? null, sourceRefs: extra?.sourceRefs ?? [],
    conclusion, methods: methods.slice(0, 3),
  });

  if (object.requires === "text-only") {
    return pass("TEXT_ONLY_OK", `契约声明 ${object.objectId} 只出文字；未发现资产接线要求。`, []);
  }
  if (anchorHits.length === 0) {
    add("ANCHOR_NOT_FOUND", "high", object.objectId, object.anchors.join(" | ") || "(无锚点)",
      `契约给 ${object.objectId} 声明的锚点在 sources 里一次都没命中，无法验证它的绘制方式。`,
      "每个 requires=asset|primitive-by-design 的对象都要能在源码里定位到绘制区。",
      ["核对 anchors 是否是源码里的字面文本（区分大小写）", "确认 sources 覆盖了真正画这个对象的文件"]);
    return fail("ANCHOR_NOT_FOUND",
      `无法定位 ${object.objectId} 的绘制代码：锚点 ${object.anchors.join(" / ") || "(未声明)"} 在 sources 中没有命中。工具不猜。`,
      ["核对 anchors 的字面写法", "把画这个对象的文件加进 sources"]);
  }

  // 锚点 → 最近一次绘制调用。规则：命中行起向后 window 行内的第一个 asset/primitive 调用。
  const allCalls = sources.flatMap(source => source.calls);
  const byFile = new Map<string, RenderCall[]>();
  for (const call of allCalls) {
    const list = byFile.get(call.file) ?? [];
    list.push(call);
    byFile.set(call.file, list);
  }

  let nearest: RenderCall | null = null;
  const windowCalls: RenderCall[] = [];
  for (const hit of anchorHits) {
    const calls = byFile.get(hit.file) ?? [];
    for (const call of calls) {
      if (call.line < hit.line || call.line > hit.line + window) continue;
      if (call.lane === "load") continue;
      windowCalls.push(call);
      if (nearest === null || call.line < nearest.line ||
        (call.line === nearest.line && call.file === hit.file && nearest.file !== hit.file)) nearest = call;
    }
  }
  const windowAssetCalls = windowCalls.filter(call => call.lane === "asset").length;
  const windowPrimitiveCalls = windowCalls.filter(call => call.lane === "primitive").length;
  const sourceRefs = [...new Set(windowCalls.map(call => `${call.file}:${call.line}`))].slice(0, 40);
  const nearestRef = nearest ? {
    file: nearest.file, line: nearest.line, lane: nearest.lane, call: nearest.call, textureKey: nearest.textureKey,
  } : null;

  // 锚点窗口里两类调用都有：判定仍由最近一次调用给出，但明确告诉人锚点不够精确。
  if (windowAssetCalls > 0 && windowPrimitiveCalls > 0 && object.requires === "asset") {
    add(WINDOW_AMBIGUOUS, "medium", object.objectId, anchorHits.map(hit => `${hit.file}:${hit.line}`).join(","),
      `${object.objectId} 的锚点窗口（${window} 行）里同时有 ${windowAssetCalls} 次资产引用与 ${windowPrimitiveCalls} 次图元绘制，可能锚点圈到了隔壁对象。`,
      "锚点应当只圈住这个对象自己的绘制代码。",
      ["把 anchor 换成更贴近绘制的字面文本", "调小 anchorWindowLines"]);
  }

  if (object.requires === "primitive-by-design") {
    const conclusion = nearest && nearest.lane === "asset"
      ? `契约声明 ${object.objectId} 就是要图元，但最近一次绘制是资产引用 ${nearest.call}（${nearest.textureKey ?? "?"}）；声明与实际不一致。`
      : `契约声明 ${object.objectId} 就是图元生态（设计意图）；实测最近绘制 ${nearest ? nearest.call : "无"}，共 ${windowPrimitiveCalls} 次图元调用。不判红。`;
    if (nearest && nearest.lane === "asset") {
      add("PRIMITIVE_DECLARATION_MISMATCH", "medium", object.objectId, `${nearest.file}:${nearest.line}`,
        conclusion, "requires=primitive-by-design 的对象不应解析到真美术。",
        ["若这里确实要用美术，把 requires 改成 asset", "否则确认是不是锚点圈错了对象"]);
      return { ...base, verdict: "PRIMITIVE_BY_DESIGN", contractViolated: false, nearestCall: nearestRef,
        windowAssetCalls, windowPrimitiveCalls, resolvedAsset: null, sourceRefs, conclusion, methods: [] };
    }
    return pass("PRIMITIVE_BY_DESIGN", conclusion, [],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  if (nearest === null) {
    add("NO_RENDER_CALL_IN_WINDOW", "high", object.objectId,
      anchorHits.map(hit => `${hit.file}:${hit.line}`).join(","),
      `${object.objectId} 的锚点命中了，但往后 ${window} 行内没有任何绘制调用。`,
      "requires=asset 的对象必须能定位到一次真实绘制。",
      ["调大 anchorWindowLines", "或把 anchor 挪到更靠近绘制调用的那一行"]);
    return fail("RENDER_CALL_NOT_FOUND",
      `${object.objectId}：锚点命中但窗口内没有绘制调用，无法确认它是怎么画的。工具不猜。`,
      ["调大 anchorWindowLines", "把 anchor 挪近绘制调用"],
      { nearestCall: null, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  if (object.requires === "optional" && nearest.lane === "primitive") {
    return pass("OPTIONAL_ABSENT",
      `${object.objectId} 是可选资产；实测由代码图元绘制（${nearest.call}），不判红。`, [],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  if (nearest.lane === "primitive") {
    add("PRIMITIVE_INSTEAD_OF_ART", "high", object.objectId, `${nearest.file}:${nearest.line}`,
      `契约要求 ${object.objectId} 有美术，实际最近一次绘制是代码直接画的图元 ${nearest.call}()；` +
      `窗口内资产引用 ${windowAssetCalls} 次、图元绘制 ${windowPrimitiveCalls} 次。这是 C8 根因 #1：代码压根没打算用美术。`,
      "requires=asset 的对象必须解析到真实存在的资产文件。",
      [`在 preload 里注册资产，并把 ${nearest.call}() 换成 add.image(x, y, "<key>")`,
        "若这里本就应该是图元，把 requires 改成 primitive-by-design（这是人的决定，工具不代做）",
        "把该对象加进失败即响的加载器，让静默回退变成抛错"]);
    return fail("PRIMITIVE_INSTEAD_OF_ART",
      `${object.objectId} 是代码画的方块，不是美术：${nearest.file}:${nearest.line} 调用了 ${nearest.call}()。`,
      ["注册资产并改用 add.image/add.sprite", "或由人改契约为 primitive-by-design"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  // nearest.lane === "asset"
  const key = nearest.textureKey;
  if (key === null) {
    add("TEXTURE_KEY_NOT_LITERAL", "medium", object.objectId, `${nearest.file}:${nearest.line}`,
      `${object.objectId} 的纹理 key 不是字面量（${nearest.call}），无法确定性解析它指向哪个资产。`,
      "key 应可静态解析；否则工具只能报「无法确认」。",
      ["把 key 写成字面量字符串", "或在契约里用 assetPath 钉死预期文件"]);
    return pass("EXISTENCE_UNVERIFIED",
      `${object.objectId}：${nearest.file}:${nearest.line} 的纹理 key 不是字面量，静态解析不到它接哪个资产。既没证据说它坏，也不能算通过。`,
      ["把 key 写成字面量", "或用 assetPath 钉死"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  const registered = registry.get(key);
  if (!registered) {
    add("UNRESOLVED_TEXTURE_KEY", "high", object.objectId, `${nearest.file}:${nearest.line}`,
      `${object.objectId} 引用了纹理 key "${key}"，但 sources 里没有任何 load.* 注册过它 —— 运行时会静默回退成方块（C8 根因 #4）。`,
      "每个被引用的纹理 key 都必须先注册。",
      [`在 preload() 里加 this.load.image("${key}", "/assets/${key}.png")`,
        "把静默回退改成失败即响：加载失败就抛错并记录 objectId",
        "核对 key 的拼写与大小写"]);
    return fail("UNRESOLVED_TEXTURE_KEY",
      `${object.objectId} 的纹理 key "${key}" 从未注册；运行时会静默回退成方块。`,
      [`在 preload() 注册 "${key}"`, "把静默回退改成抛错"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }
  if (registered.servedPath === "") {
    add("ASSET_PATH_NOT_LITERAL", "medium", object.objectId, registered.registeredBy,
      `${object.objectId} 的 key "${key}" 注册于 ${registered.registeredBy}，但注册路径不是字面量，无法定位文件。`,
      "注册路径应可静态解析。", ["把路径写成字面量", "或在契约里用 assetPath 钉死"]);
    return pass("EXISTENCE_UNVERIFIED",
      `${object.objectId}：key "${key}" 已在 ${registered.registeredBy} 注册，但注册路径不是字面量，文件存在性未验证。`,
      ["把路径写成字面量", "或用 assetPath 钉死"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  const publicDir = contract.publicDir;
  const diskPath = publicDir ? servedToDiskPath(publicDir, registered.servedPath) : null;
  if (!publicDir || !diskPath) {
    add("PUBLIC_DIR_UNSET", "medium", object.objectId, registered.servedPath,
      `${object.objectId} 解析到服务端路径 ${registered.servedPath}，但契约没给 publicDir（或路径非法），无法映射到磁盘文件。`,
      "给了 publicDir 才能核实文件真实存在与内容哈希。",
      ["在契约里加 publicDir（如 public）", "确认服务端路径以 / 开头且不含 .."]);
    return pass("EXISTENCE_UNVERIFIED",
      `${object.objectId}：代码级接线成立（key "${key}" 注册到 ${registered.servedPath}），但契约没给 publicDir，磁盘文件存在性未验证。`,
      ["在契约里加 publicDir"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  const absolute = resolve(projectRoot, diskPath);
  assertInside(projectRoot, absolute);
  const facts = await fileFacts(absolute);
  if (!facts) {
    add("MISSING_ASSET_FILE", "high", object.objectId, diskPath,
      `${object.objectId} 的 key "${key}" 注册到 ${registered.servedPath}（磁盘 ${diskPath}），但该文件不存在 —— 运行时 404 后静默回退成方块。`,
      "注册路径必须指向真实存在的文件。",
      ["确认文件是否随资产移动/提交而丢失", "核对大小写与扩展名", "把 404 回退改成抛错"]);
    return fail("MISSING_ASSET_FILE",
      `${object.objectId}：注册路径 ${registered.servedPath} 对应的文件 ${diskPath} 不存在。`,
      ["补齐该文件", "或修正注册路径"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  if (object.sha256 && object.sha256 !== facts.sha256) {
    add("ASSET_HASH_MISMATCH", "high", object.objectId, diskPath,
      `${object.objectId} 的资产内容与契约钉死的哈希不符：契约 ${object.sha256.slice(0, 12)}…，实际 ${facts.sha256.slice(0, 12)}…。`,
      "钉死哈希的对象，内容不得变化。",
      ["确认是不是被换成了占位图", "若换图是有意的，由人更新契约里的 sha256"]);
    return fail("ASSET_HASH_MISMATCH",
      `${object.objectId}：${diskPath} 的内容哈希与契约不符（可能被换成了占位图）。`,
      ["核对是否被换成占位图", "由人更新契约哈希"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  if (object.assetPath && object.assetPath !== diskPath) {
    add("ASSET_PATH_MISMATCH", "high", object.objectId, diskPath,
      `${object.objectId} 契约钉死 ${object.assetPath}，实际解析到 ${diskPath}。`,
      "解析结果必须等于契约钉死的路径。",
      ["核对 preload 里的路径", "或由人更新契约 assetPath"]);
    return fail("ASSET_PATH_MISMATCH",
      `${object.objectId}：契约钉死 ${object.assetPath}，实际接到 ${diskPath}。`,
      ["核对注册路径", "或由人更新契约"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
  }

  let inBuild: boolean | null = null;
  if (contract.buildOutputDir) {
    // 打包产物镜像 publicDir 的内容（Vite/多数静态构建的约定）：去掉第一段目录名再接到产物目录。
    // 用 "/" 拼而不是 join()，避免 Windows 反斜杠进台账，破坏跨平台可 diff。
    const buildPath = [contract.buildOutputDir, ...diskPath.split("/").slice(1)].join("/");
    const buildAbsolute = resolve(projectRoot, buildPath);
    assertInside(projectRoot, buildAbsolute);
    inBuild = await exists(buildAbsolute);
    if (!inBuild) {
      add("MISSING_FROM_BUILD", "high", object.objectId, buildPath,
        `${object.objectId} 的资产在源目录里有（${diskPath}，${facts.bytes} 字节），但构建产物 ${buildPath} 里没有 —— 这就是「编辑器正常、发布方块」的精确位置（C8 根因 #3 的 Web 形态）。`,
        "源码引用到的资产必须出现在构建产物里。",
        ["确认该目录是否在打包白名单内", "核对是不是被字符串路径/软引用绕过而没进包", "跑一次构建后重测"]);
      return fail("MISSING_FROM_BUILD",
        `${object.objectId}：源里有 ${diskPath}，构建产物里没有 ${buildPath}；发布版会是方块。`,
        ["把该资产纳入打包", "核对软引用是否被 cook"],
        { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, sourceRefs });
    }
  }

  const resolvedAsset = {
    servedPath: registered.servedPath, diskPath, sha256: facts.sha256, bytes: facts.bytes,
    inBuild, registeredBy: registered.registeredBy,
  };
  const buildText = inBuild === null ? "构建产物未核对（契约没给 buildOutputDir）" : inBuild ? "构建产物里有" : "构建产物里没有";
  const conclusion = `${object.objectId} 接线正常：契约要求 ${object.kind ?? "asset"} → key "${key}"（注册于 ${registered.registeredBy}）→ ` +
    `${diskPath}（${facts.bytes} 字节，sha256 ${facts.sha256.slice(0, 12)}…）→ ${buildText}。` +
    (windowPrimitiveCalls > 0 ? ` 注意窗口内另有 ${windowPrimitiveCalls} 次图元绘制。` : "");

  if (windowPrimitiveCalls > 0) {
    return pass("WIRED_WITH_PRIMITIVES", conclusion,
      ["若这些图元是装饰底纹，可忽略；若是本应用美术的部分，拆成独立 objectId 再判"],
      { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, resolvedAsset, sourceRefs });
  }
  return pass("WIRED", conclusion, [],
    { nearestCall: nearestRef, windowAssetCalls, windowPrimitiveCalls, resolvedAsset, sourceRefs });
}

/** 台账差分：跨构建可 diff，是 C9 回归爆破半径的输入。 */
export function compareAssetLedgers(current: AssetTruthLedger, baseline: AssetTruthLedger): NonNullable<AssetTruthLedger["comparison"]> {
  if (baseline.targetId !== current.targetId) {
    return { comparable: false, reason: `基线属于项目 ${baseline.targetId}，当前是 ${current.targetId}；不能跨项目对照。`, degraded: [], improved: [], added: [], removed: [] };
  }
  if (baseline.contractSha256 !== current.contractSha256) {
    return { comparable: false, reason: "契约本身变了（哈希不同）：判定标准不一样，两次不是同一个验收。", degraded: [], improved: [], added: [], removed: [] };
  }
  const before = new Map(baseline.rows.map(row => [row.objectId, row.verdict]));
  const after = new Map(current.rows.map(row => [row.objectId, row.verdict]));
  const degraded: { objectId: string; from: AssetVerdict; to: AssetVerdict }[] = [];
  const improved: { objectId: string; from: AssetVerdict; to: AssetVerdict }[] = [];
  for (const [objectId, to] of after) {
    const from = before.get(objectId);
    if (from === undefined) continue;
    if (from === to) continue;
    const fromBad = CONTRACT_VIOLATIONS.includes(from);
    const toBad = CONTRACT_VIOLATIONS.includes(to);
    if (!fromBad && toBad) degraded.push({ objectId, from, to });
    else if (fromBad && !toBad) improved.push({ objectId, from, to });
  }
  return {
    comparable: true, reason: null, degraded, improved,
    added: [...after.keys()].filter(objectId => !before.has(objectId)),
    removed: [...before.keys()].filter(objectId => !after.has(objectId)),
  };
}

/** 台账内容指纹：不含时间戳与耗时，用于判断「同一契约下接线有没有变」。 */
export function assetLedgerDigest(ledger: AssetTruthLedger): string {
  return sha256(canonical(ledger.rows.map(row => ({
    objectId: row.objectId, verdict: row.verdict,
    sha256: row.resolvedAsset?.sha256 ?? null,
    nearest: row.nearestCall ? `${row.nearestCall.file}:${row.nearestCall.line}:${row.nearestCall.call}` : null,
  }))));
}

/**
 * 跑一次资产体检并落盘台账。
 *
 * 只写 contract.json / ledger.json / ledger.sha256；report.md 由调用方写，
 * 这样 asset-truth 不必反向依赖 asset-report（避免循环导入）。
 */
export async function runAssetTruth(
  runsRoot: string, rawContract: unknown, options: AssetTruthOptions,
): Promise<{ directory: string; ledger: AssetTruthLedger }> {
  const contract = AssetContractSchema.parse(rawContract);
  const baseline = options.baseline;
  // 基线不可对照是真跑必然得出的「假对照」，所以提前拦掉，不让人白等一次扫描。
  if (baseline && baseline.targetId !== contract.targetId) throw new Error("ASSET_BASELINE_INCOMPATIBLE");
  if (baseline && baseline.contractSha256 !== assetContractHash(contract)) throw new Error("ASSET_BASELINE_INCOMPATIBLE");
  const ledger = await checkAssetTruth(contract, options);
  const directory = join(runsRoot, `asset-truth-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "contract.json"), JSON.stringify(contract, null, 2), { flag: "wx" });
  const body = JSON.stringify(ledger, null, 2);
  await writeFile(join(directory, "ledger.json"), body, { flag: "wx" });
  await writeFile(join(directory, "ledger.sha256"), `${sha256(body)}\n`, { flag: "wx" });
  return { directory, ledger };
}

/** 读回一份台账；哈希不符即拒绝，不能拿被改过的台账当基线。 */
export async function readAssetLedger(directory: string): Promise<AssetTruthLedger> {
  const { withinRoot } = await import("./artifact.ts");
  const file = await withinRoot(directory, "ledger.json");
  const body = await readFile(file, "utf8");
  const recorded = (await readFile(await withinRoot(directory, "ledger.sha256"), "utf8")).trim();
  if (sha256(body) !== recorded) throw new Error("ASSET_LEDGER_HASH_MISMATCH");
  return AssetTruthLedgerSchema.parse(JSON.parse(body) as unknown);
}
