import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  LAYER_SLOTS, evaluateRulePack, parseCollisionMatrix, parseRulePack, parseTagManager,
  runPreflightRules, type PreflightRulePack, type ProjectTexts,
} from "../packages/runner/src/preflight-rules.ts";

const BASE_LAYERS = (() => {
  const layers = Array.from({ length: LAYER_SLOTS }, () => "");
  layers[0] = "Default";
  layers[1] = "TransparentFX";
  layers[2] = "Ignore Raycast";
  layers[4] = "Water";
  layers[5] = "UI";
  layers[8] = "Enemy";
  return layers;
})();

function tagManagerText(tags: string[], layers: readonly string[], omitTags = false): string {
  const lines = ["%YAML 1.1", "TagManager:", "  serializedVersion: 2"];
  if (!omitTags) {
    if (tags.length === 0) lines.push("  tags: []");
    else lines.push("  tags:", ...tags.map(tag => `  - ${tag}`));
  }
  lines.push("  layers:", ...layers.map(layer => (layer === "" ? "  - " : `  - ${layer}`)));
  lines.push("  m_SortingLayers:", "  - name: Default", "    uniqueID: 0");
  return lines.join("\n");
}

const LINK_XML = [
  "<linker>",
  '  <assembly fullname="UnityEngine.UI" preserve="all" />',
  '  <type fullname="PlayRangerBridge" preserve="all" />',
  "</linker>",
].join("\n");

const PACK: PreflightRulePack = {
  schemaVersion: 1,
  id: "test-unity",
  requiredTags: ["Enemy"],
  requiredLayers: [{ name: "UI" }, { name: "Enemy", minIndex: 8 }],
  physics: { mustCollide: [["Default", "Default"], ["Default", "Enemy"]], mustNotCollide: [] },
  stripping: { requireLinkXml: true, requiredLinkXmlTokens: ["UnityEngine.UI", "PlayRangerBridge"] },
};

function baseline(overrides: Partial<ProjectTexts> = {}): ProjectTexts {
  return {
    tagManager: tagManagerText(["Enemy"], BASE_LAYERS),
    dynamicsManager: `PhysicsManager:\n  m_LayerCollisionMatrix: ${"f".repeat(256)}\n`,
    linkXml: LINK_XML,
    ...overrides,
  };
}

const ruleIds = (texts: ProjectTexts): string[] =>
  evaluateRulePack(PACK, texts).findings.map(finding => finding.ruleId);

describe("配置解析（T2.2 / D12）", () => {
  test("tags 的两种 YAML 形态都认（[] 与 - item）", () => {
    expect(parseTagManager(tagManagerText([], BASE_LAYERS)).tags).toEqual([]);
    expect(parseTagManager(tagManagerText(["Enemy", "Player"], BASE_LAYERS)).tags)
      .toEqual(["Enemy", "Player"]);
  });

  test("层表空槽是合法值（不是缺失）", () => {
    const state = parseTagManager(tagManagerText(["Enemy"], BASE_LAYERS));
    expect(state.layers).toHaveLength(LAYER_SLOTS);
    expect(state.layers?.[3]).toBe("");
    expect(state.layers?.[8]).toBe("Enemy");
  });

  test("碰撞矩阵支持 hex 与十进制列表两种形态", () => {
    expect(parseCollisionMatrix(`m_LayerCollisionMatrix: ${"f".repeat(256)}`).words)
      .toHaveLength(LAYER_SLOTS);
    expect(parseCollisionMatrix(`m_LayerCollisionMatrix: ${Array(32).fill("4294967295").join(",")}`).words)
      .toHaveLength(LAYER_SLOTS);
    expect(parseCollisionMatrix("m_LayerCollisionMatrix: ffffffff").reason).toBe("LENGTH_8");
    expect(parseCollisionMatrix("PhysicsManager: {}").reason).toBe("FIELD_MISSING");
  });

  test("规则包结构校验：字段写错要报字段名", () => {
    expect(() => parseRulePack({ schemaVersion: 2, id: "x" }))
      .toThrow(/PREFLIGHT_RULES_PACK_INVALID:schemaVersion/);
    expect(() => parseRulePack({ schemaVersion: 1, id: "" })).toThrow(/id_required/);
    expect(() => parseRulePack({ schemaVersion: 1, id: "x", requiredTags: "Enemy" }))
      .toThrow(/requiredTags_must_be_string_array/);
    expect(() => parseRulePack({
      schemaVersion: 1, id: "x", physics: { mustCollide: [["A"]] },
    })).toThrow(/physics\.mustCollide\[0\]_must_be_pair_of_strings/);
  });

  test("仓库自带的 regexrealm 规则包可以解析", async () => {
    const raw = JSON.parse(await readFile(
      join(import.meta.dirname, "..", "packages", "runner", "preflight-rules", "regexrealm.json"),
      "utf8",
    ));
    const pack = parseRulePack(raw);
    expect(pack.id).toBe("regexrealm-unity");
    expect(pack.requiredTags).toContain("Enemy");
    expect(pack.stripping.requiredLinkXmlTokens).toContain("PlayRangerBridge");
  });
});

describe("历史事故回放（10 条，基线必须零误报）", () => {
  test("基线健康配置 → 0 条判定（误报数 0）", () => {
    const report = evaluateRulePack(PACK, baseline());
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checked).toEqual({ tags: 1, layers: 2, physicsPairs: 2, strippingTokens: 2 });
  });

  test("① TagManager tags 为空（CompareTag 恒 false）", () => {
    expect(ruleIds(baseline({ tagManager: tagManagerText([], BASE_LAYERS) })))
      .toContain("tag.required_missing");
  });

  test("② tag 重复声明", () => {
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy", "Enemy"], BASE_LAYERS) })))
      .toContain("tag.duplicate");
  });

  test("③ TagManager 缺 tags 段（不可解析，不当通过）", () => {
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy"], BASE_LAYERS, true) })))
      .toContain("tag.manager_unparsed");
  });

  test("④ 层表被截短（索引整体错位）", () => {
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy"], BASE_LAYERS.slice(0, 8)) })))
      .toContain("layer.table_short");
  });

  test("⑤ 层名重复", () => {
    const layers = [...BASE_LAYERS];
    layers[9] = "Enemy";
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy"], layers) })))
      .toContain("layer.duplicate_name");
  });

  test("⑥ 必需层缺失", () => {
    const layers = [...BASE_LAYERS];
    layers[8] = "";
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy"], layers) })))
      .toContain("layer.required_missing");
  });

  test("⑦ 必需层被挪到约定索引之下", () => {
    const layers = [...BASE_LAYERS];
    layers[8] = "";
    layers[3] = "Enemy";
    expect(ruleIds(baseline({ tagManager: tagManagerText(["Enemy"], layers) })))
      .toContain("layer.index_unexpected");
  });

  test("⑧ 约定必需碰撞对被关闭（角色穿墙/触发器失效）", () => {
    expect(ruleIds(baseline({
      dynamicsManager: `PhysicsManager:\n  m_LayerCollisionMatrix: fffffffe${"f".repeat(248)}\n`,
    }))).toContain("physics.pair_blocked");
  });

  test("⑨ 碰撞矩阵解析失败（长度不对）", () => {
    expect(ruleIds(baseline({
      dynamicsManager: `PhysicsManager:\n  m_LayerCollisionMatrix: ${"f".repeat(64)}\n`,
    }))).toContain("physics.matrix_unparsed");
  });

  test("⑩ link.xml 缺剥离保留项（WebGL 运行时缺失）", () => {
    expect(ruleIds(baseline({
      linkXml: '<linker>\n  <type fullname="PlayRangerBridge" preserve="all" />\n</linker>',
    }))).toContain("stripping.required_token_missing");
  });

  test("附加：link.xml 整个缺失也判失败（不是静默通过）", () => {
    expect(ruleIds(baseline({ linkXml: null }))).toContain("stripping.link_xml_missing");
  });

  test("附加：规则引用未声明的层只报 medium，不冒充 high", () => {
    const pack: PreflightRulePack = {
      ...PACK,
      physics: { mustCollide: [["Ghost", "Default"]], mustNotCollide: [] },
    };
    const report = evaluateRulePack(pack, baseline());
    const finding = report.findings.find(item => item.ruleId === "physics.pair_blocked");
    expect(finding?.severity).toBe("medium");
    expect(report.ok).toBe(true);
  });

  test("回放汇总：拦截 10/10，误报 0/1", () => {
    const layers = (mutate: (list: string[]) => void): string => {
      const list = [...BASE_LAYERS];
      mutate(list);
      return tagManagerText(["Enemy"], list);
    };
    const matrix = (firstWord: string): string =>
      `PhysicsManager:\n  m_LayerCollisionMatrix: ${firstWord}${"f".repeat(248)}\n`;
    const incidents: { name: string; texts: ProjectTexts; expect: string }[] = [
      { name: "tags_empty", texts: baseline({ tagManager: tagManagerText([], BASE_LAYERS) }), expect: "tag.required_missing" },
      { name: "tag_duplicate", texts: baseline({ tagManager: tagManagerText(["Enemy", "Enemy"], BASE_LAYERS) }), expect: "tag.duplicate" },
      { name: "tags_section_missing", texts: baseline({ tagManager: tagManagerText(["Enemy"], BASE_LAYERS, true) }), expect: "tag.manager_unparsed" },
      { name: "layer_table_short", texts: baseline({ tagManager: tagManagerText(["Enemy"], BASE_LAYERS.slice(0, 8)) }), expect: "layer.table_short" },
      { name: "layer_duplicate", texts: baseline({ tagManager: layers(list => { list[9] = "Enemy"; }) }), expect: "layer.duplicate_name" },
      { name: "layer_missing", texts: baseline({ tagManager: layers(list => { list[8] = ""; }) }), expect: "layer.required_missing" },
      { name: "layer_moved", texts: baseline({ tagManager: layers(list => { list[8] = ""; list[3] = "Enemy"; }) }), expect: "layer.index_unexpected" },
      { name: "pair_blocked", texts: baseline({ dynamicsManager: matrix("fffffffe") }), expect: "physics.pair_blocked" },
      { name: "matrix_bad", texts: baseline({ dynamicsManager: `PhysicsManager:\n  m_LayerCollisionMatrix: ${"f".repeat(64)}\n` }), expect: "physics.matrix_unparsed" },
      { name: "link_token_missing", texts: baseline({ linkXml: '<linker>\n  <type fullname="PlayRangerBridge" preserve="all" />\n</linker>' }), expect: "stripping.required_token_missing" },
    ];
    const intercepted = incidents.filter(item => ruleIds(item.texts).includes(item.expect));
    expect(intercepted).toHaveLength(10);
    expect(evaluateRulePack(PACK, baseline()).findings).toHaveLength(0);
  });
});

describe("端到端：读真实目录结构并落报告", () => {
  test("临时项目 → PASS，报告两件套落盘", async () => {
    const project = await mkdtemp(join(tmpdir(), "preflight-rules-"));
    await mkdir(join(project, "ProjectSettings"), { recursive: true });
    await mkdir(join(project, "Assets"), { recursive: true });
    await writeFile(join(project, "ProjectSettings", "TagManager.asset"),
      tagManagerText(["Enemy"], BASE_LAYERS));
    await writeFile(join(project, "ProjectSettings", "DynamicsManager.asset"),
      `PhysicsManager:\n  m_LayerCollisionMatrix: ${"f".repeat(256)}\n`);
    await writeFile(join(project, "Assets", "link.xml"), LINK_XML);
    const packFile = join(project, "pack.json");
    await writeFile(packFile, JSON.stringify(PACK));
    const runs = await mkdtemp(join(tmpdir(), "preflight-runs-"));

    const result = await runPreflightRules(project, runs, undefined, packFile);
    expect(result.report.ok).toBe(true);
    expect(result.files).toEqual({ tagManager: true, dynamicsManager: true, linkXml: true });
    const saved = JSON.parse(await readFile(join(result.directory, "report.json"), "utf8"));
    expect(saved.packId).toBe("test-unity");
    expect(saved.findings).toEqual([]);
  });

  test("临时项目缺 TagManager → high 判定（缺文件不等于通过）", async () => {
    const project = await mkdtemp(join(tmpdir(), "preflight-rules-"));
    await mkdir(join(project, "Assets"), { recursive: true });
    const packFile = join(project, "pack.json");
    await writeFile(packFile, JSON.stringify(PACK));
    const runs = await mkdtemp(join(tmpdir(), "preflight-runs-"));
    const result = await runPreflightRules(project, runs, undefined, packFile);
    expect(result.report.ok).toBe(false);
    expect(result.report.findings.map(item => item.ruleId)).toContain("tag.manager_unparsed");
  });
});
