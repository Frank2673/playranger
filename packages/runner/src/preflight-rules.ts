import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runsRoot } from "./paths.ts";

/**
 * 配置不变量包（T2.2 / D12，2026-11-10）：把「tag / layer / 物理矩阵 / 剥离保留项」写成数据，
 * 由本模块只读消费。规则不进代码，改规则只改 JSON。
 *
 * 为什么是这四类：它们都是「Unity 设置里一行写错、游戏静默失效」的事故面——
 * - `TagManager.asset` 的 `tags: []` 让 `CompareTag("Enemy")` 恒 false（2026-11-01 实证）；
 * - 层表被截短/重名让遮罩与射线失效；
 * - `DynamicsManager.asset` 的碰撞矩阵关掉一对，角色穿墙或触发器永不触发；
 * - WebGL 剥离（Extreme + stripEngineCode）删掉 UI/字体/碰撞体/SendMessage 接收者，
 *   构建日志 Succeeded、运行时才炸（2026-11-08 实证：CapsuleCollider 不存在 + FontProvider 为空）。
 *
 * 边界（写进报告，避免被当成"全量检查"）：
 * - 只读四个文件（TagManager / DynamicsManager / link.xml），不解析场景与 prefab；
 * - 不判断「这个 tag 该不该用」，只判断规则包声明的项是否成立；
 * - 缺文件不等于通过：缺失会产出 `*_UNPARSED` / `STRIPPING_LINK_XML_MISSING`（medium/high）。
 */

export interface RequiredLayer {
  name: string;
  /** 该项目约定的最小层索引（用于抓「层被挪位」这类静默事故）。 */
  minIndex?: number;
}

export interface PreflightRulePack {
  schemaVersion: 1;
  id: string;
  requiredTags: string[];
  requiredLayers: RequiredLayer[];
  physics: {
    mustCollide: [string, string][];
    mustNotCollide: [string, string][];
  };
  stripping: {
    requireLinkXml: boolean;
    requiredLinkXmlTokens: string[];
  };
}

export type RuleSeverity = "high" | "medium";

export interface RuleFinding {
  /** 稳定标识：`<域>.<判定>`，用于跨次比对与基线 diff。 */
  ruleId: string;
  severity: RuleSeverity;
  message: string;
  evidence?: string;
}

export interface PreflightRuleReport {
  packId: string;
  checked: {
    tags: number;
    layers: number;
    physicsPairs: number;
    strippingTokens: number;
  };
  findings: RuleFinding[];
  ok: boolean;
}

export interface ProjectTexts {
  tagManager: string | null;
  dynamicsManager: string | null;
  linkXml: string | null;
}

/** 解析 Unity YAML 的字符串列表（`tags: []` 与 `- item` 两种形态）。 */
export function parseYamlList(lines: readonly string[], key: string): string[] | null {
  const start = lines.findIndex(line => line.trimStart().startsWith(`${key}:`));
  if (start < 0) return null;
  const line = lines[start]!;
  const inline = line.slice(line.indexOf(":") + 1).trim();
  if (inline === "[]") return [];
  if (inline !== "") return [inline];

  const out: string[] = [];
  for (let index = start + 1; index < lines.length; index++) {
    const candidate = lines[index]!;
    const item = /^\s{2}-\s?(.*)$/.exec(candidate);
    if (!item) break;
    out.push(item[1]!.trim());
  }
  return out;
}

export interface TagManagerState {
  tags: string[] | null;
  layers: string[] | null;
}

export function parseTagManager(text: string): TagManagerState {
  const lines = text.split(/\r?\n/);
  return { tags: parseYamlList(lines, "tags"), layers: parseYamlList(lines, "layers") };
}

/** 层表固定 32 槽；Unity 允许空名（表示未使用），所以长度而非"非空数"才是判据。 */
export const LAYER_SLOTS = 32;

export interface CollisionMatrixState {
  words: number[] | null;
  reason?: string;
}

export function parseCollisionMatrix(text: string): CollisionMatrixState {
  const match = /m_LayerCollisionMatrix:\s*([0-9a-fA-F,\s]+)/.exec(text);
  if (!match) return { words: null, reason: "FIELD_MISSING" };
  const raw = match[1]!.replace(/\s+/g, "");
  if (raw.includes(",")) {
    const parts = raw.split(",").filter(Boolean);
    if (parts.length !== LAYER_SLOTS) return { words: null, reason: `LENGTH_${parts.length}` };
    return { words: parts.map(part => Number.parseInt(part, 10) >>> 0) };
  }
  if (!/^[0-9a-fA-F]+$/.test(raw)) return { words: null, reason: "NOT_HEX" };
  if (raw.length !== LAYER_SLOTS * 8) return { words: null, reason: `LENGTH_${raw.length}` };
  const words: number[] = [];
  for (let index = 0; index < LAYER_SLOTS; index++) {
    words.push(Number.parseInt(raw.slice(index * 8, index * 8 + 8), 16) >>> 0);
  }
  return { words };
}

/** 矩阵第 i 个 word 的第 j 位 = 层 i 与层 j 是否碰撞。 */
export function pairCollides(words: readonly number[], a: number, b: number): boolean {
  return ((words[a]! >>> b) & 1) === 1;
}

/** 纯判定：不碰文件系统，测试可以直接喂字符串。 */
export function evaluateRulePack(pack: PreflightRulePack, texts: ProjectTexts): PreflightRuleReport {
  const findings: RuleFinding[] = [];
  const checked = { tags: 0, layers: 0, physicsPairs: 0, strippingTokens: 0 };

  const tagsState = texts.tagManager === null ? null : parseTagManager(texts.tagManager);
  if (tagsState === null || tagsState.tags === null || tagsState.layers === null) {
    findings.push({
      ruleId: "tag.manager_unparsed", severity: "high",
      message: "TagManager.asset 缺失或无法解析（tags/layers 段未找到）",
    });
  } else {
    for (const tag of pack.requiredTags) {
      checked.tags++;
      if (!tagsState.tags.includes(tag)) {
        findings.push({
          ruleId: "tag.required_missing", severity: "high",
          message: `必需 tag「${tag}」未在 TagManager 中声明（CompareTag 会恒为 false）`,
          evidence: `tags=[${tagsState.tags.join(",")}]`,
        });
      }
    }
    const seen = new Set<string>();
    for (const tag of tagsState.tags) {
      if (seen.has(tag)) {
        findings.push({
          ruleId: "tag.duplicate", severity: "medium",
          message: `tag「${tag}」声明了多次（Unity 会静默保留一个）`,
        });
      }
      seen.add(tag);
    }

    if (tagsState.layers.length !== LAYER_SLOTS) {
      findings.push({
        ruleId: "layer.table_short", severity: "high",
        message: `层表长度为 ${tagsState.layers.length}，应为 ${LAYER_SLOTS}（层索引会整体错位）`,
      });
    }
    const layerNames = new Map<string, number[]>();
    tagsState.layers.forEach((name, index) => {
      if (!name) return;
      const list = layerNames.get(name) ?? [];
      list.push(index);
      layerNames.set(name, list);
    });
    for (const [name, indexes] of layerNames) {
      if (indexes.length > 1) {
        findings.push({
          ruleId: "layer.duplicate_name", severity: "medium",
          message: `层名「${name}」出现在多个索引（${indexes.join(",")}），遮罩/射线会混淆`,
        });
      }
    }
    for (const layer of pack.requiredLayers) {
      checked.layers++;
      const indexes = layerNames.get(layer.name);
      if (!indexes) {
        findings.push({
          ruleId: "layer.required_missing", severity: "high",
          message: `必需层「${layer.name}」未在 TagManager 中声明`,
        });
        continue;
      }
      if (layer.minIndex !== undefined && indexes[0]! < layer.minIndex) {
        findings.push({
          ruleId: "layer.index_unexpected", severity: "medium",
          message: `层「${layer.name}」位于索引 ${indexes[0]}，低于约定下限 ${layer.minIndex}`,
        });
      }
    }

    const matrix = texts.dynamicsManager === null
      ? { words: null, reason: "FILE_MISSING" as string }
      : parseCollisionMatrix(texts.dynamicsManager);
    if (matrix.words === null) {
      findings.push({
        ruleId: "physics.matrix_unparsed", severity: "high",
        message: `碰撞矩阵不可用（${matrix.reason ?? "UNKNOWN"}），无法确认必需碰撞对`,
      });
    } else {
      const indexOf = (name: string): number | null => {
        const found = layerNames.get(name);
        return found && found.length > 0 ? found[0]! : null;
      };
      const judgePair = (
        pair: [string, string], expect: boolean, ruleId: string, why: string,
      ): void => {
        checked.physicsPairs++;
        const a = indexOf(pair[0]);
        const b = indexOf(pair[1]);
        if (a === null || b === null) {
          findings.push({
            ruleId,
            severity: "medium",
            message: `规则引用了未声明的层「${a === null ? pair[0] : pair[1]}」，该条未生效`,
          });
          return;
        }
        const actual = pairCollides(matrix.words!, a, b);
        if (actual !== expect) {
          findings.push({
            ruleId, severity: "high",
            message: `${why}：层 ${a}(${pair[0]}) ↔ 层 ${b}(${pair[1]}) 实际为 ${actual ? "碰撞" : "不碰撞"}`,
          });
        }
      };
      for (const pair of pack.physics.mustCollide) {
        judgePair(pair, true, "physics.pair_blocked", "约定必须碰撞的对被关闭");
      }
      for (const pair of pack.physics.mustNotCollide) {
        judgePair(pair, false, "physics.pair_unexpected", "约定不碰撞的对被打开");
      }
    }
  }

  if (pack.stripping.requireLinkXml && texts.linkXml === null) {
    findings.push({
      ruleId: "stripping.link_xml_missing", severity: "high",
      message: "缺少 Assets/link.xml：WebGL 剥离会删掉运行期构建的类型（UI/字体/碰撞体/SendMessage）",
    });
  } else if (texts.linkXml !== null) {
    for (const token of pack.stripping.requiredLinkXmlTokens) {
      checked.strippingTokens++;
      if (!texts.linkXml.includes(token)) {
        findings.push({
          ruleId: "stripping.required_token_missing", severity: "high",
          message: `link.xml 未保留「${token}」，Extreme 剥离下会在运行时缺失`,
          evidence: token,
        });
      }
    }
  }

  return {
    packId: pack.id,
    checked,
    findings,
    ok: findings.every(finding => finding.severity !== "high"),
  };
}

/** 规则包是数据，但结构必须校验：字段写错时要报出具体字段，而不是静默少查一项。 */
export function parseRulePack(raw: unknown): PreflightRulePack {
  const invalid = (detail: string): never => {
    throw new Error(`PREFLIGHT_RULES_PACK_INVALID:${detail}`);
  };
  if (typeof raw !== "object" || raw === null) invalid("root_not_object");
  const pack = raw as Record<string, unknown>;
  if (pack.schemaVersion !== 1) invalid("schemaVersion_must_be_1");
  if (typeof pack.id !== "string" || pack.id.trim() === "") invalid("id_required");
  const packId = pack.id as string;
  const asStringArray = (value: unknown, field: string): string[] => {
    if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
      invalid(`${field}_must_be_string_array`);
    }
    return value as string[];
  };
  const requiredTags = asStringArray(pack.requiredTags ?? [], "requiredTags");
  const layersRaw = (pack.requiredLayers ?? []) as unknown[];
  const requiredLayers: RequiredLayer[] = layersRaw.map((item, index) => {
    if (typeof item !== "object" || item === null) invalid(`requiredLayers[${index}]_not_object`);
    const layer = item as Record<string, unknown>;
    if (typeof layer.name !== "string" || layer.name.trim() === "") {
      invalid(`requiredLayers[${index}].name_required`);
    }
    if (layer.minIndex !== undefined && typeof layer.minIndex !== "number") {
      invalid(`requiredLayers[${index}].minIndex_must_be_number`);
    }
    return { name: layer.name as string, minIndex: layer.minIndex as number | undefined };
  });

  const physicsRaw = (pack.physics ?? {}) as Record<string, unknown>;
  const pairs = (value: unknown, field: string): [string, string][] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) invalid(`${field}_must_be_array`);
    return (value as unknown[]).map((pair, index) => {
      if (!Array.isArray(pair) || pair.length !== 2) {
        invalid(`${field}[${index}]_must_be_pair_of_strings`);
      }
      const [first, second] = pair as unknown[];
      if (typeof first !== "string" || typeof second !== "string") {
        invalid(`${field}[${index}]_must_be_pair_of_strings`);
      }
      return [first, second] as [string, string];
    });
  };

  const strippingRaw = (pack.stripping ?? {}) as Record<string, unknown>;
  return {
    schemaVersion: 1,
    id: packId,
    requiredTags,
    requiredLayers,
    physics: {
      mustCollide: pairs(physicsRaw.mustCollide, "physics.mustCollide"),
      mustNotCollide: pairs(physicsRaw.mustNotCollide, "physics.mustNotCollide"),
    },
    stripping: {
      requireLinkXml: strippingRaw.requireLinkXml !== false,
      requiredLinkXmlTokens: asStringArray(
        strippingRaw.requiredLinkXmlTokens ?? [], "stripping.requiredLinkXmlTokens",
      ),
    },
  };
}

async function readOptional(path: string, limit = 1_000_000): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > limit) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export interface PreflightRulesRunResult {
  directory: string;
  report: PreflightRuleReport;
  elapsedMs: number;
  projectRoot: string;
  packPath: string | null;
  files: { tagManager: boolean; dynamicsManager: boolean; linkXml: boolean };
}

export async function runPreflightRules(
  projectRoot: string, root: string, runsDir?: string, packPath?: string,
): Promise<PreflightRulesRunResult> {
  const startedAt = Date.now();
  const base = resolve(projectRoot);
  const packFile = packPath ? resolve(packPath) : null;
  if (packFile === null) throw new Error("PREFLIGHT_RULES_PACK_REQUIRED");
  const pack = parseRulePack(JSON.parse(await readFile(packFile, "utf8")));

  const texts: ProjectTexts = {
    tagManager: await readOptional(join(base, "ProjectSettings", "TagManager.asset")),
    dynamicsManager: await readOptional(join(base, "ProjectSettings", "DynamicsManager.asset")),
    linkXml: await readOptional(join(base, "Assets", "link.xml")),
  };
  const report = evaluateRulePack(pack, texts);

  const directory = join(runsRoot(root, runsDir), `preflight-rules-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "report.json"), JSON.stringify({
    ...report,
    packPath: packFile,
    projectRoot: base,
    files: {
      tagManager: texts.tagManager !== null,
      dynamicsManager: texts.dynamicsManager !== null,
      linkXml: texts.linkXml !== null,
    },
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Preflight rules（配置不变量）",
    "",
    `- 项目根：${base}`,
    `- 规则包：${pack.id}（${packFile}）`,
    `- 检查项：tags ${report.checked.tags} / layers ${report.checked.layers} / physics ${report.checked.physicsPairs} / stripping ${report.checked.strippingTokens}`,
    `- 结论：**${report.ok ? "PASS" : "FAIL"}**（high ${report.findings.filter(item => item.severity === "high").length} / medium ${report.findings.filter(item => item.severity === "medium").length}）`,
    "",
    ...(report.findings.length > 0
      ? [
        "| 规则 | 级别 | 说明 | 证据 |",
        "|---|---|---|---|",
        ...report.findings.map(item =>
          `| ${item.ruleId} | ${item.severity} | ${item.message} | ${item.evidence ?? "-"} |`),
      ]
      : ["未发现违规。"]),
    "",
    "## 边界",
    "",
    "- 只读 `ProjectSettings/TagManager.asset`、`ProjectSettings/DynamicsManager.asset`、`Assets/link.xml`；不解析场景/prefab。",
    "- 缺文件不当作通过：缺文件会产出对应 `*_unparsed` / `link_xml_missing` 判定。",
    "- 规则包是数据：新增检查只改 JSON，不改本文件。",
  ].join("\n"));

  return {
    directory, report, elapsedMs: Date.now() - startedAt, projectRoot: base,
    packPath: packFile,
    files: {
      tagManager: texts.tagManager !== null,
      dynamicsManager: texts.dynamicsManager !== null,
      linkXml: texts.linkXml !== null,
    },
  };
}
