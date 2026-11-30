import { describe, expect, test } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "../packages/runner/src/artifact.ts";
import {
  CONTRACT_VIOLATIONS, UNVERIFIED_VERDICTS, AssetTruthLedgerSchema, assetLedgerDigest,
  checkAssetTruth, compareAssetLedgers, readAssetLedger, runAssetTruth, scanSource, servedToDiskPath,
  type AssetTruthLedger, type AssetVerdict,
} from "../packages/runner/src/asset-truth.ts";
import { AssetContractSchema, assetContractHash } from "../packages/runner/src/asset-contract.ts";
import {
  ASSET_CHECK_BUDGET_MS, assetMarkdown, assetRemediation, assetSummaryLine,
} from "../packages/runner/src/asset-report.ts";
import gridContract from "../examples/asset-contract-grid-game.json";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-asset-"));

/** 段间固定 4 行空档 + anchorWindowLines=3，保证每个锚点窗口只圈住自己那一段。 */
const GAP = ["", "", "", ""];

/**
 * 管线里会 `add()` 的全部判定码。修法表必须逐条覆盖——
 * 少了哪条，报告会退化成「未收录的判定码」兜底句，等于没给修法。
 */
const PIPELINE_CODES = [
  "PRIMITIVE_INSTEAD_OF_ART", "UNRESOLVED_TEXTURE_KEY", "DUPLICATE_TEXTURE_KEY",
  "MISSING_ASSET_FILE", "MISSING_FROM_BUILD", "ASSET_HASH_MISMATCH", "ASSET_PATH_MISMATCH",
  "ANCHOR_NOT_FOUND", "NO_RENDER_CALL_IN_WINDOW", "ANCHOR_WINDOW_AMBIGUOUS",
  "TEXTURE_KEY_NOT_LITERAL", "ASSET_PATH_NOT_LITERAL", "PUBLIC_DIR_UNSET",
  "SOURCE_NOT_FOUND", "SOURCE_TOO_LARGE", "ASSET_DEGRADED", "ASSET_DECLARED_UNUSED",
  "PRIMITIVE_DECLARATION_MISMATCH", "GROUNDING_UNAVAILABLE", "GROUNDING_DECLARED_UNVERIFIABLE",
] as const;

const HERO_BYTES = "<svg>real hero art</svg>";
const HERO_SHA = sha256(HERO_BYTES);
/** 契约钉的是「真美术」的哈希，磁盘上放的却是占位方块 —— 事故 6。 */
const SWAPPED_SHA = sha256("<svg>real chest art</svg>");

const RENDER_TS = [
  "// 渲染源码夹具：每个对象一段，锚点是 `// obj:<id>` 注释行。",
  "export function preload(scene: Phaser.Scene) {",
  `  scene.load.image("hero", "/assets/hero.png");`,
  `  scene.load.image("gone", "/assets/gone.png");`,
  `  scene.load.image("unbuilt", "/assets/unbuilt.png");`,
  `  scene.load.image("swapped", "/assets/swapped.png");`,
  `  scene.load.image("misrouted", "/assets/actual.png");`,
  `  scene.load.image("shared", "/assets/shared-a.png");`,
  `  scene.load.image("shared", "/assets/shared-b.png");`,
  "}",
  "",
  "export function draw(scene: Phaser.Scene, gfx: Phaser.GameObjects.Graphics) {",
  "  // obj:blockGfx",
  "  gfx.fillRect(10, 10, 32, 32);",
  ...GAP,
  "  // obj:blockFactory",
  "  scene.add.rectangle(0, 0, 40, 40);",
  ...GAP,
  "  // obj:ghostKey",
  `  scene.add.image(0, 0, "never-registered");`,
  ...GAP,
  "  // obj:missingFile",
  `  scene.add.image(0, 0, "gone");`,
  ...GAP,
  "  // obj:notInBuild",
  `  scene.add.image(0, 0, "unbuilt");`,
  ...GAP,
  "  // obj:placeholderSwap",
  `  scene.add.image(0, 0, "swapped");`,
  ...GAP,
  "  // obj:wrongAsset",
  `  scene.add.image(0, 0, "misrouted");`,
  ...GAP,
  "  // obj:silentSkip",
  "  const at = { x: 0, y: 0 };",
  "  queue.push(at);",
  ...GAP,
  "  // obj:dupKey",
  `  scene.add.image(0, 0, "shared");`,
  ...GAP,
  "  // obj:hero",
  `  scene.add.image(0, 0, "hero");`,
  ...GAP,
  "  // obj:tile",
  "  gfx.fillRoundedRect(0, 0, 60, 60, 5);",
  ...GAP,
  "  // obj:label",
  `  scene.add.text(0, 0, "EXIT");`,
  ...GAP,
  "  // obj:deco",
  "  gfx.fillCircle(8, 8, 3);",
  "}",
].join("\n");

/** 事故 8：契约锚点在重构后一次都没命中；源码里刻意不存在 `// obj:refactored`。 */
const DYNAMIC_TS = [
  "export function preload(scene: Phaser.Scene) {",
  `  scene.load.image("dynamic", assetUrl);`,
  `  scene.load.image("literal", "/assets/literal.png");`,
  "}",
  "",
  "export function draw(scene: Phaser.Scene) {",
  "  // obj:dynamicPath",
  `  scene.add.image(0, 0, "dynamic");`,
  ...GAP,
  "  // obj:dynamicKey",
  "  scene.add.image(0, 0, keyName);",
  ...GAP,
  "  // obj:literalPath",
  `  scene.add.image(0, 0, "literal");`,
  "}",
].join("\n");

const AMBIGUOUS_TS = [
  "export function draw(scene: Phaser.Scene, gfx: Phaser.GameObjects.Graphics) {",
  "  // obj:ambiguous",
  "  gfx.fillRect(0, 0, 4, 4);",
  `  scene.add.image(0, 0, "hero");`,
  "}",
].join("\n");

/** 10 起注入的方块事故：id = 契约 objectId，code = 期望被拦下的判定码。 */
const INCIDENTS = [
  { id: "blockGfx", code: "PRIMITIVE_INSTEAD_OF_ART", scope: "object" },
  { id: "blockFactory", code: "PRIMITIVE_INSTEAD_OF_ART", scope: "object" },
  { id: "ghostKey", code: "UNRESOLVED_TEXTURE_KEY", scope: "object" },
  { id: "missingFile", code: "MISSING_ASSET_FILE", scope: "object" },
  { id: "notInBuild", code: "MISSING_FROM_BUILD", scope: "object" },
  { id: "placeholderSwap", code: "ASSET_HASH_MISMATCH", scope: "object" },
  { id: "wrongAsset", code: "ASSET_PATH_MISMATCH", scope: "object" },
  { id: "refactored", code: "ANCHOR_NOT_FOUND", scope: "object" },
  { id: "silentSkip", code: "NO_RENDER_CALL_IN_WINDOW", scope: "object" },
  // 同 key 二次注册是全局事实，不归属单个对象，所以按 `*` 记账。
  { id: "dupKey", code: "DUPLICATE_TEXTURE_KEY", scope: "global" },
] as const;

const CONTROLS = ["hero", "tile", "label", "deco"] as const;

async function buildFixture(): Promise<string> {
  const root = await tempRoot();
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "public", "assets"), { recursive: true });
  await mkdir(join(root, "dist", "assets"), { recursive: true });
  await mkdir(join(root, "runs"), { recursive: true });
  await writeFile(join(root, "src", "render.ts"), RENDER_TS, "utf8");
  await writeFile(join(root, "src", "dynamic.ts"), DYNAMIC_TS, "utf8");
  await writeFile(join(root, "src", "ambiguous.ts"), AMBIGUOUS_TS, "utf8");
  await writeFile(join(root, "public", "assets", "hero.png"), HERO_BYTES, "utf8");
  await writeFile(join(root, "public", "assets", "literal.png"), "<svg>literal path art</svg>", "utf8");
  await writeFile(join(root, "public", "assets", "unbuilt.png"), "<svg>art not in build</svg>", "utf8");
  // 被换成占位方块的文件：磁盘内容与契约钉死的哈希故意不同。
  await writeFile(join(root, "public", "assets", "swapped.png"), "PLACEHOLDER-BLOCK", "utf8");
  await writeFile(join(root, "public", "assets", "actual.png"), "<svg>the wrong asset</svg>", "utf8");
  await writeFile(join(root, "public", "assets", "shared-a.png"), "<svg>first registration</svg>", "utf8");
  await writeFile(join(root, "public", "assets", "shared-b.png"), "<svg>second registration</svg>", "utf8");
  // public/assets/gone.png 刻意不创建 —— 事故 4。
  await writeFile(join(root, "dist", "assets", "hero.png"), HERO_BYTES, "utf8");
  await writeFile(join(root, "dist", "assets", "shared-b.png"), "<svg>second registration</svg>", "utf8");
  // dist/assets/unbuilt.png 刻意不创建 —— 事故 5「编辑器正常、发布方块」。
  return root;
}

function mainContract(): unknown {
  return {
    version: "0.1", targetId: "block-incidents", targetKind: "test-fixture", engine: "phaser",
    sources: ["src/render.ts"], publicDir: "public", buildOutputDir: "dist", anchorWindowLines: 3,
    objects: [
      { objectId: "blockGfx", requires: "asset", kind: "sprite", anchors: ["// obj:blockGfx"] },
      { objectId: "blockFactory", requires: "asset", kind: "sprite", anchors: ["// obj:blockFactory"] },
      { objectId: "ghostKey", requires: "asset", kind: "texture", anchors: ["// obj:ghostKey"] },
      { objectId: "missingFile", requires: "asset", kind: "texture", anchors: ["// obj:missingFile"] },
      { objectId: "notInBuild", requires: "asset", kind: "texture", anchors: ["// obj:notInBuild"] },
      { objectId: "placeholderSwap", requires: "asset", kind: "texture", anchors: ["// obj:placeholderSwap"],
        assetPath: "public/assets/swapped.png", sha256: SWAPPED_SHA },
      { objectId: "wrongAsset", requires: "asset", kind: "texture", anchors: ["// obj:wrongAsset"],
        assetPath: "public/assets/intended.png" },
      { objectId: "refactored", requires: "asset", kind: "sprite", anchors: ["// obj:refactored"] },
      { objectId: "silentSkip", requires: "asset", kind: "sprite", anchors: ["// obj:silentSkip"] },
      { objectId: "dupKey", requires: "asset", kind: "texture", anchors: ["// obj:dupKey"] },
      { objectId: "hero", requires: "asset", kind: "sprite", anchors: ["// obj:hero"],
        assetPath: "public/assets/hero.png", sha256: HERO_SHA },
      { objectId: "tile", requires: "primitive-by-design", anchors: ["// obj:tile"],
        note: "棋盘格底纹是设计意图，不是缺美术；契约这么写，门就是绿的。" },
      { objectId: "label", requires: "text-only", anchors: [] },
      { objectId: "deco", requires: "optional", anchors: ["// obj:deco"] },
    ],
    grounding: { nameLevelIds: ["hero", "dupKey"], screenLevel: false, engineLevel: false },
  };
}

/** 三条「静态解析不到」的对象；不给 publicDir 时再补一条 PUBLIC_DIR_UNSET。 */
function unverifiedContract(withPublicDir: boolean): unknown {
  return {
    version: "0.1", targetId: "unverified", targetKind: "test-fixture", engine: "phaser",
    sources: ["src/dynamic.ts"], anchorWindowLines: 3,
    ...(withPublicDir ? { publicDir: "public" } : {}),
    objects: [
      { objectId: "dynamicPath", requires: "asset", kind: "texture", anchors: ["// obj:dynamicPath"] },
      { objectId: "dynamicKey", requires: "asset", kind: "texture", anchors: ["// obj:dynamicKey"] },
      { objectId: "literalPath", requires: "asset", kind: "texture", anchors: ["// obj:literalPath"] },
    ],
    grounding: { nameLevelIds: [], screenLevel: false, engineLevel: false },
  };
}

const row = (ledger: AssetTruthLedger, objectId: string) =>
  ledger.rows.find(item => item.objectId === objectId)!;

describe("§4.7 验收：注入 10 起方块事故，拦下 ≥9、误报 ≤1", () => {
  test("10 起全部被拦下，且判到具体文件行与调用名", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const missed = INCIDENTS.filter(incident => !ledger.findings.some(finding =>
      finding.severity === "high" && finding.code === incident.code
      && finding.objectId === (incident.scope === "global" ? "*" : incident.id)));
    expect(missed.map(item => `${item.id}/${item.code}`)).toEqual([]);
    expect(ledger.summary.contractViolations).toBeGreaterThanOrEqual(9);
  });

  test("4 条对照组一个都没被误伤：误报 0 ≤ 1", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const falsePositives = CONTROLS.filter(id =>
      row(ledger, id).contractViolated
      || ledger.findings.some(finding => finding.objectId === id && finding.severity === "high"));
    expect(falsePositives).toEqual([]);
    expect(falsePositives.length).toBeLessThanOrEqual(1);
  });

  test("对照组各自的结论：真接线 WIRED、声明图元 PASS、纯文字 PASS、可选 PASS", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    expect(row(ledger, "hero").verdict).toBe("WIRED");
    expect(row(ledger, "hero").resolvedAsset?.sha256).toBe(HERO_SHA);
    expect(row(ledger, "hero").resolvedAsset?.inBuild).toBe(true);
    expect(row(ledger, "tile").verdict).toBe("PRIMITIVE_BY_DESIGN");
    expect(row(ledger, "label").verdict).toBe("TEXT_ONLY_OK");
    expect(row(ledger, "deco").verdict).toBe("OPTIONAL_ABSENT");
    expect(ledger.summary.declaredPrimitive).toBe(1);
  });

  test("每起事故落到 8 类契约违反之一，且违反一律 FAIL 不降级为 WARN", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const violated = ledger.rows.filter(item => item.contractViolated).map(item => item.verdict);
    // 8 类契约违反判据全部被真实代码路径打到（blockGfx/blockFactory 共用 PRIMITIVE_INSTEAD_OF_ART）。
    expect(new Set(violated)).toEqual(new Set(CONTRACT_VIOLATIONS));
    for (const item of ledger.rows.filter(entry => entry.contractViolated)) {
      expect(CONTRACT_VIOLATIONS).toContain(item.verdict);
      expect(ledger.findings.some(finding =>
        finding.objectId === item.objectId && finding.severity === "high")).toBe(true);
    }
    expect(ledger.status).toBe("issues-found");
  });

  test("事故 10 的关键点：被覆盖的 key 解析结果本身是健康的，仍然拦下", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    // 台账按「实际生效的那一条」解析（后注册覆盖前注册是 Phaser 的真实行为）。
    expect(row(ledger, "dupKey").resolvedAsset?.diskPath).toBe("public/assets/shared-b.png");
    expect(row(ledger, "dupKey").verdict).toBe("WIRED");
    const finding = ledger.findings.find(item => item.code === "DUPLICATE_TEXTURE_KEY")!;
    expect(finding.severity).toBe("high");
    expect(finding.observed).toContain("shared-a.png");
    expect(finding.observed).toContain("shared-b.png");
    expect(finding.rootCauseConfirmed).toBe(false);
  });

  test("事故定位到 file:line 与调用名，不是一句笼统的「有方块」", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const blockGfx = row(ledger, "blockGfx");
    expect(blockGfx.nearestCall?.call).toBe("fillRect");
    expect(blockGfx.nearestCall?.lane).toBe("primitive");
    expect(blockGfx.anchorHits[0]?.line).toBeLessThan(blockGfx.nearestCall!.line);
    expect(row(ledger, "blockFactory").nearestCall?.call).toBe("add.rectangle");
    expect(row(ledger, "ghostKey").nearestCall?.textureKey).toBe("never-registered");
  });

  test("§4.7 单次体检 ≤ 60s", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    expect(ledger.elapsedMs).toBeLessThanOrEqual(ASSET_CHECK_BUDGET_MS);
  });
});

describe("接地道：没有 T3 就没有真正的「指哪打哪」", () => {
  test("显式输出 GROUNDING_UNAVAILABLE 并停止，不从像素猜对象", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    expect(ledger.grounding.halted).toBe(true);
    expect(ledger.grounding.screenLevel.available).toBe(false);
    expect(ledger.grounding.engineLevel.available).toBe(false);
    expect(ledger.findings.some(item => item.code === "GROUNDING_UNAVAILABLE")).toBe(true);
    expect(ledger.grounding.nameLevelCoverage).toBeCloseTo(2 / 14, 5);
    expect(ledger.grounding.nameLevel.filter(item => item.grounded).map(item => item.objectId))
      .toEqual(["dupKey", "hero"]);
  });

  test("声明了工具侧并不具备的接地能力 → 不被静默放过", async () => {
    const root = await buildFixture();
    const contract = mainContract() as { grounding: { screenLevel: boolean; engineLevel: boolean } };
    contract.grounding.screenLevel = true;
    contract.grounding.engineLevel = true;
    const ledger = await checkAssetTruth(contract, { root });
    const declared = ledger.findings.filter(item => item.code === "GROUNDING_DECLARED_UNVERIFIABLE");
    expect(declared).toHaveLength(2);
    expect(declared.every(item => item.severity === "high")).toBe(true);
    expect(ledger.grounding.halted).toBe(true);
  });

  test("精确指向 ≥95% 只在有 T3 的项目上要求；无 T3 时不给覆盖率承诺", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    expect(ledger.grounding.engineLevel.available).toBe(false);
    expect(ledger.grounding.nameLevelCoverage).toBeLessThan(0.95);
    expect(ledger.status).not.toBe("wired");
  });
});

describe("三值诚实：查不了 ≠ 坏了，也 ≠ 通过", () => {
  test("非字面量 key / 非字面量路径 → EXISTENCE_UNVERIFIED，不算契约违反", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(unverifiedContract(true), { root });
    expect(row(ledger, "dynamicKey").verdict).toBe("EXISTENCE_UNVERIFIED");
    expect(row(ledger, "dynamicPath").verdict).toBe("EXISTENCE_UNVERIFIED");
    expect(ledger.summary.contractViolations).toBe(0);
    expect(ledger.summary.unverified).toBe(2);
    expect(ledger.rows.every(item => !item.contractViolated)).toBe(true);
    // 单独成一档，不写成 wired：否则「没验」会被当成「没问题」。
    expect(ledger.status).toBe("unverified");
    expect(UNVERIFIED_VERDICTS).toContain("EXISTENCE_UNVERIFIED");
    expect(ledger.findings.map(item => item.code)).toContain("TEXTURE_KEY_NOT_LITERAL");
    expect(ledger.findings.map(item => item.code)).toContain("ASSET_PATH_NOT_LITERAL");
    expect(ledger.findings.filter(item => item.severity === "high")).toHaveLength(0);
  });

  test("「查不了」只因缺信息：补上 publicDir，同一个对象立刻判成 WIRED", async () => {
    const root = await buildFixture();
    const withoutDir = await checkAssetTruth(unverifiedContract(false), { root });
    const withDir = await checkAssetTruth(unverifiedContract(true), { root });
    expect(row(withoutDir, "literalPath").verdict).toBe("EXISTENCE_UNVERIFIED");
    expect(row(withDir, "literalPath").verdict).toBe("WIRED");
    expect(row(withDir, "literalPath").resolvedAsset?.diskPath).toBe("public/assets/literal.png");
  });

  test("契约没给 publicDir → 代码级接线成立但存在性未验证，不谎报 MISSING", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(unverifiedContract(false), { root });
    expect(ledger.summary.contractViolations).toBe(0);
    expect(ledger.summary.unverified).toBe(3);
    expect(ledger.status).toBe("unverified");
    expect(ledger.findings.map(item => item.code)).toContain("PUBLIC_DIR_UNSET");
    expect(ledger.findings.map(item => item.code)).not.toContain("MISSING_ASSET_FILE");
  });

  test("源码不存在 / 超限：报事实，不猜内容", async () => {
    const root = await buildFixture();
    const contract = mainContract() as { sources: string[] };
    contract.sources = ["src/moved-away.ts"];
    const ledger = await checkAssetTruth(contract, { root });
    expect(ledger.findings.map(item => item.code)).toContain("SOURCE_NOT_FOUND");
    // 没有源码就没有任何行判定：不得凭空给出 WIRED。
    expect(ledger.summary.wired).toBe(0);
    expect(ledger.rows.filter(item => item.requires !== "text-only")
      .every(item => item.verdict === "ANCHOR_NOT_FOUND")).toBe(true);
    expect(ledger.summary.contractViolations).toBe(13);
  });
});

describe("锚点窗口：判定仍由最近一次调用给出，但明确说锚点不够精确", () => {
  test("窗口里同时有资产引用与图元绘制 → ANCHOR_WINDOW_AMBIGUOUS(medium)", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth({
      version: "0.1", targetId: "ambiguous", targetKind: "test-fixture", engine: "phaser",
      sources: ["src/ambiguous.ts"], publicDir: "public", buildOutputDir: "dist", anchorWindowLines: 3,
      objects: [{ objectId: "ambiguous", requires: "asset", kind: "sprite", anchors: ["// obj:ambiguous"] }],
      grounding: { nameLevelIds: [], screenLevel: false, engineLevel: false },
    }, { root });
    const only = row(ledger, "ambiguous");
    expect(only.windowAssetCalls).toBe(1);
    expect(only.windowPrimitiveCalls).toBe(1);
    expect(only.verdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    const ambiguous = ledger.findings.find(item => item.code === "ANCHOR_WINDOW_AMBIGUOUS")!;
    expect(ambiguous.severity).toBe("medium");
    expect(ambiguous.methods.length).toBeGreaterThan(0);
  });

  test("锚点只在 sources 里做字面匹配，不做模糊、不跨窗口", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    // 事故 9：锚点命中但窗口内没有绘制调用 —— 不猜、不放宽窗口。
    expect(row(ledger, "silentSkip").verdict).toBe("RENDER_CALL_NOT_FOUND");
    expect(row(ledger, "silentSkip").anchorHits).toHaveLength(1);
    expect(row(ledger, "silentSkip").windowPrimitiveCalls).toBe(0);
    // 段间 4 行空档没有被窗口（3 行）吃到隔壁对象。
    expect(row(ledger, "blockGfx").windowPrimitiveCalls).toBe(1);
    expect(row(ledger, "blockGfx").windowAssetCalls).toBe(0);
  });
});

describe("契约由人写：Schema 挡住会绕过校验的写法", () => {
  const base = () => mainContract() as Record<string, unknown>;

  test("路径穿越、绝对路径、通配符一律拒绝", () => {
    expect(() => AssetContractSchema.parse({ ...base(), sources: ["../outside/render.ts"] })).toThrow();
    expect(() => AssetContractSchema.parse({ ...base(), sources: ["/etc/passwd"] })).toThrow();
    expect(() => AssetContractSchema.parse({ ...base(), sources: ["src/*.ts"] })).toThrow();
  });

  test("requires=asset 却没锚点 = 无法验证，直接拒绝", () => {
    const contract = base();
    (contract.objects as Record<string, unknown>[]).push({ objectId: "noAnchor", requires: "asset", anchors: [] });
    expect(() => AssetContractSchema.parse(contract)).toThrow();
  });

  test("给了 sha256 就必须给 assetPath；给了 buildOutputDir 就必须给 publicDir", () => {
    const contract = base();
    (contract.objects as Record<string, unknown>[]).push({
      objectId: "hashOnly", requires: "asset", anchors: ["// obj:hero"], sha256: HERO_SHA,
    });
    expect(() => AssetContractSchema.parse(contract)).toThrow();
    expect(() => AssetContractSchema.parse({ ...base(), publicDir: undefined })).toThrow();
  });

  test("objectId 重复即拒绝：台账靠它 diff，不能有两个同名的", () => {
    const contract = base();
    (contract.objects as Record<string, unknown>[]).push({ objectId: "hero", requires: "text-only", anchors: [] });
    expect(() => AssetContractSchema.parse(contract)).toThrow();
  });

  test("anchorWindowLines 有下限上限，且默认值生效", () => {
    expect(() => AssetContractSchema.parse({ ...base(), anchorWindowLines: 1 })).toThrow();
    expect(() => AssetContractSchema.parse({ ...base(), anchorWindowLines: 999 })).toThrow();
    const rest = base();
    delete rest.anchorWindowLines;
    expect(AssetContractSchema.parse(rest).anchorWindowLines).toBe(12);
  });

  test("契约哈希只随判定标准变：改 anchors/note 都算换了验收", () => {
    const parsed = AssetContractSchema.parse(base());
    expect(assetContractHash(parsed)).toHaveLength(64);
    const tweaked = base();
    (tweaked.objects as Record<string, unknown>[])[0]!.note = "换了一句说明";
    expect(assetContractHash(AssetContractSchema.parse(tweaked))).not.toBe(assetContractHash(parsed));
  });
});

describe("扫描原语：一行多调用、add.text 不算资产、参数括号配对", () => {
  test("链式图元一行两次都记下来", () => {
    const calls = scanSource("a.ts", "gfx.fillRect(0,0,2,2).fillRect(4,4,2,2);", "phaser");
    expect(calls.filter(call => call.lane === "primitive")).toHaveLength(2);
  });

  test("字符串里的括号与逗号不参与切分", () => {
    const calls = scanSource("a.ts", `this.add.image(0, 0, "k(1),x");`, "phaser");
    expect(calls[0]?.textureKey).toBe("k(1),x");
  });

  test("add.text 不是资产引用：文字对象不该被当成缺美术", () => {
    const calls = scanSource("a.ts", `this.add.text(0, 0, "EXIT");`, "phaser");
    expect(calls).toHaveLength(0);
  });

  test("非字面量 key/路径解析为 null，不臆造字符串", () => {
    const calls = scanSource("a.ts", "this.load.image(keyVar, pathVar);", "phaser");
    expect(calls[0]?.lane).toBe("load");
    expect(calls[0]?.textureKey).toBeNull();
    expect(calls[0]?.servedPath).toBeNull();
  });

  test("服务端路径 → 磁盘路径：拒绝穿越与非根路径", () => {
    expect(servedToDiskPath("public", "/assets/hero.png")).toBe("public/assets/hero.png");
    expect(servedToDiskPath("public", "assets/hero.png")).toBeNull();
    expect(servedToDiskPath("public", "/../secret.png")).toBeNull();
    expect(servedToDiskPath("public", "/")).toBeNull();
  });
});

describe("台账跨构建可 diff，但判定标准变了就不可对照", () => {
  test("已接线退化成占位 → ASSET_DEGRADED 直接作为回归阻断", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "src"), { recursive: true });
    await mkdir(join(root, "public", "assets"), { recursive: true });
    await writeFile(join(root, "public", "assets", "hero.png"), HERO_BYTES, "utf8");
    const contract = {
      version: "0.1", targetId: "regress", targetKind: "test-fixture", engine: "phaser",
      sources: ["src/render.ts"], publicDir: "public", anchorWindowLines: 3,
      objects: [{ objectId: "hero", requires: "asset", kind: "sprite", anchors: ["// obj:hero"] }],
      grounding: { nameLevelIds: [], screenLevel: false, engineLevel: false },
    };
    const preload = `export function preload(scene) {\n  scene.load.image("hero", "/assets/hero.png");\n}\n`;
    await writeFile(join(root, "src", "render.ts"),
      `${preload}export function draw(scene) {\n  // obj:hero\n  scene.add.image(0, 0, "hero");\n}`, "utf8");
    const baseline = await checkAssetTruth(contract, { root });
    expect(row(baseline, "hero").verdict).toBe("WIRED");

    // 一次「顺手重构」把 add.image 换成了图元绘制 —— 正是要抓住的那种改动。
    await writeFile(join(root, "src", "render.ts"),
      `${preload}export function draw(scene, gfx) {\n  // obj:hero\n  gfx.fillRect(0, 0, 32, 32);\n}`, "utf8");
    const current = await checkAssetTruth(contract, { root, baseline });
    expect(row(current, "hero").verdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(current.comparison?.comparable).toBe(true);
    expect(current.comparison?.degraded).toEqual([
      { objectId: "hero", from: "WIRED", to: "PRIMITIVE_INSTEAD_OF_ART" },
    ]);
    expect(current.findings.some(item => item.code === "ASSET_DEGRADED" && item.severity === "high")).toBe(true);
    expect(assetLedgerDigest(current)).not.toBe(assetLedgerDigest(baseline));
  });

  test("修好后记为 improved，不是把历史抹掉", () => {
    const baseline = fakeLedger("regress", [fakeRow("hero", "PRIMITIVE_INSTEAD_OF_ART")]);
    const current = fakeLedger("regress", [fakeRow("hero", "WIRED")]);
    const comparison = compareAssetLedgers(current, baseline);
    expect(comparison.improved).toEqual([{ objectId: "hero", from: "PRIMITIVE_INSTEAD_OF_ART", to: "WIRED" }]);
    expect(comparison.degraded).toEqual([]);
  });

  test("跨项目、跨契约哈希都判为不可对照", () => {
    const current = fakeLedger("regress");
    expect(compareAssetLedgers(current, fakeLedger("other-project")).comparable).toBe(false);
    expect(compareAssetLedgers(current, { ...fakeLedger("regress"), contractSha256: "a".repeat(64) })
      .reason).toContain("契约本身变了");
  });

  test("新增/移除对象分开记，不混进退化", () => {
    const baseline = fakeLedger("regress", [fakeRow("old", "WIRED")]);
    const current = fakeLedger("regress", [fakeRow("fresh", "WIRED")]);
    const comparison = compareAssetLedgers(current, baseline);
    expect(comparison.added).toEqual(["fresh"]);
    expect(comparison.removed).toEqual(["old"]);
    expect(comparison.degraded).toEqual([]);
  });
});

describe("落盘与读回：哈希不符即拒绝，不能拿被改过的台账当基线", () => {
  test("runAssetTruth → readAssetLedger 往返一致", async () => {
    const root = await buildFixture();
    const { directory, ledger } = await runAssetTruth(join(root, "runs"), mainContract(), { root });
    expect(ledger.contractSha256).toBe(assetContractHash(AssetContractSchema.parse(mainContract())));
    const back = await readAssetLedger(directory);
    expect(back.rows.map(item => item.objectId)).toEqual(ledger.rows.map(item => item.objectId));
    expect(assetLedgerDigest(back)).toBe(assetLedgerDigest(ledger));
  });

  test("台账被改动过 → ASSET_LEDGER_HASH_MISMATCH", async () => {
    const root = await buildFixture();
    const { directory } = await runAssetTruth(join(root, "runs"), mainContract(), { root });
    const file = join(directory, "ledger.json");
    const original = await readAssetLedger(directory);
    // 把 FAIL 手改成 PASS 是最典型的「让报告好看一点」。
    const tampered = JSON.parse(JSON.stringify(original)) as AssetTruthLedger;
    for (const item of tampered.rows) item.contractViolated = false;
    tampered.status = "wired";
    await writeFile(file, JSON.stringify(tampered, null, 2), "utf8");
    await expect(readAssetLedger(directory)).rejects.toThrow("ASSET_LEDGER_HASH_MISMATCH");
  });

  test("基线的契约哈希不同 → ASSET_BASELINE_INCOMPATIBLE，不让人白等一次扫描", async () => {
    const root = await buildFixture();
    const baseline = fakeLedger("block-incidents");
    await expect(runAssetTruth(join(root, "runs"), mainContract(), { root, baseline }))
      .rejects.toThrow("ASSET_BASELINE_INCOMPATIBLE");
    await expect(runAssetTruth(join(root, "runs"), mainContract(), { root, baseline: fakeLedger("other") }))
      .rejects.toThrow("ASSET_BASELINE_INCOMPATIBLE");
  });
});

describe("报告与修法：每条判定都有下一步，不退化成兜底句", () => {
  test("管线里全部判定码都有修法条目", () => {
    for (const code of PIPELINE_CODES) {
      const remedy = assetRemediation(code);
      expect(remedy.rootCause).not.toContain("未收录");
      expect(remedy.methods.length).toBeGreaterThan(0);
      expect(remedy.methods.length).toBeLessThanOrEqual(3);
    }
  });

  test("台账里实际出现的每个码都被修法表覆盖", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const codes = new Set(ledger.findings.map(item => item.code));
    expect(codes.size).toBeGreaterThan(5);
    for (const code of codes) {
      expect(PIPELINE_CODES).toContain(code as typeof PIPELINE_CODES[number]);
      expect(assetRemediation(code).rootCause).not.toContain("未收录");
    }
  });

  test("报告写明「查不了」与「接地不可用」，不写审美结论", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    const markdown = assetMarkdown(ledger);
    expect(markdown).toContain("GROUNDING_UNAVAILABLE");
    expect(markdown).toContain("rootCauseConfirmed=false");
    expect(markdown).toContain("未调用任何模型");
    expect(assetSummaryLine(ledger)).toContain("block-incidents");
    expect(assetSummaryLine(ledger)).toContain("契约违反 9");
    // 工具不裁决美术风格：报告里不得出现「不好看」这类审美判断。
    expect(markdown).not.toContain("不好看");
  });

  test("每条修法都带 rootCauseConfirmed=false：不宣称自己确认了根因", async () => {
    const root = await buildFixture();
    const ledger = await checkAssetTruth(mainContract(), { root });
    expect(ledger.findings.every(item => item.rootCauseConfirmed === false)).toBe(true);
    expect(ledger.findings.every(item => item.methods.length <= 3)).toBe(true);
    // 指纹去重：同一 (targetId, code, objectId, location) 只记一条。
    expect(new Set(ledger.findings.map(item => item.fingerprint)).size).toBe(ledger.findings.length);
  });
});

describe("仓库自带夹具：examples 里的契约对真实 scene.ts 的判定被钉住", () => {
  test("grid-game 的 6 个对象结论不漂移", async () => {
    const ledger = await checkAssetTruth(gridContract, { root: repoRoot });
    expect(AssetContractSchema.parse(gridContract).targetId).toBe("grid-fixture");
    expect(row(ledger, "player").verdict).toBe("WIRED");
    expect(row(ledger, "chest").verdict).toBe("WIRED");
    // C8 根因 #1 在自家代码里的真实实例：出口/钥匙/墙都是代码画的图元。
    expect(row(ledger, "exit").verdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(row(ledger, "key").verdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(row(ledger, "wall").verdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(row(ledger, "tile").verdict).toBe("PRIMITIVE_BY_DESIGN");
    expect(ledger.summary.contractViolations).toBe(3);
    expect(ledger.status).toBe("issues-found");
  });
});

// ------------------------------------------------------------------ 夹具

type LedgerRow = AssetTruthLedger["rows"][number];

function fakeRow(objectId: string, verdict: AssetVerdict): LedgerRow {
  return {
    objectId, requires: "asset", kind: "sprite", anchors: [`// obj:${objectId}`], anchorHits: [],
    nearestCall: null, windowAssetCalls: 0, windowPrimitiveCalls: 0, resolvedAsset: null,
    sourceRefs: [], verdict, contractViolated: CONTRACT_VIOLATIONS.includes(verdict),
    conclusion: "夹具行。", methods: [],
  };
}

/** 用真 Schema 校验夹具，避免测试自己漂移成不合法台账。 */
function fakeLedger(targetId: string, rows: LedgerRow[] = [fakeRow("hero", "WIRED")]): AssetTruthLedger {
  const violated = rows.filter(item => item.contractViolated).length;
  return AssetTruthLedgerSchema.parse({
    version: "0.1", targetId, targetKind: "test-fixture", engine: "phaser",
    createdAt: new Date().toISOString(), contractSha256: "b".repeat(64), projectRoot: targetId,
    status: violated > 0 ? "issues-found" : "wired",
    summary: {
      objects: rows.length, wired: rows.length - violated, contractViolations: violated,
      unverified: 0, declaredPrimitive: 0, findings: 0, high: 0,
    },
    rows,
    grounding: {
      nameLevel: rows.map(item => ({ objectId: item.objectId, grounded: false })),
      nameLevelCoverage: 0,
      screenLevel: { declared: false, available: false, reason: "夹具" },
      engineLevel: { declared: false, available: false, reason: "夹具" },
      halted: true,
    },
    findings: [], comparison: null, elapsedMs: 0,
  });
}
