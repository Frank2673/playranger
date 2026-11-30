import { describe, expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import {
  assetLedgerToFacts, crossCheckClaims, crossCheckMarkdown, crossCheckSummaryLine,
  type CrossCheckOptions, type ToolFact,
} from "../packages/runner/src/cross-check.ts";
import { VisualReviewSchema, type VisualReview } from "../packages/runner/src/visual-review.ts";
import {
  AssetTruthLedgerSchema, CONTRACT_VIOLATIONS, checkAssetTruth,
  type AssetTruthLedger, type AssetVerdict,
} from "../packages/runner/src/asset-truth.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";
import gridContract from "../examples/asset-contract-grid-game.json";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * X3 验收（对齐 docs 里写死的判据）：
 * 注入 5 条假视觉结论 → 全部被拦为 `UNVERIFIED`，一条都不许立项。
 * 另需证明：真有工具证据时判 `FILED`，工具证据相反时判 `CONFLICT` 且两边并排。
 */

type Finding = VisualReview["findings"][number];

const TARGET = "grid-lab";
const PRESERVE = ["输入行为", "关卡拓扑"];

function claim(overrides: Partial<{
  id: string; category: Finding["category"]; subjectIds: string[]; observed: string;
}> = {}): Finding {
  return VisualReviewSchema.parse({
    scenes: [{ frameId: "frame-000", description: "夹具场景描述。",
      visibleElements: ["角色轮廓"], limitations: "单帧夹具，未观察真实模型输出。" }],
    findings: [{
      id: overrides.id ?? "f-1",
      category: overrides.category ?? "missing-asset",
      frameIds: ["frame-000"],
      subjectIds: overrides.subjectIds ?? [],
      observed: overrides.observed ?? "夹具结论：这里看起来缺美术。",
      expectedFromContract: "契约要求这里是手绘角色立绘。",
      bounds: null,
      hypothesis: "夹具假设，未经工具确认。",
      recommendation: {
        scope: "single-asset", allowedFiles: [],
        minimalChange: "先定位资产注册，再决定改法。",
        whyBestFit: "不重建场景。", smallerAlternative: "只记录，不改。",
        preserve: PRESERVE, verification: ["同视角截图对照"], uncertainty: "夹具未确认。",
      },
    }],
    untested: ["其余关卡未测。"],
  }).findings[0]!;
}

function review(...findings: Finding[]): VisualReview {
  return {
    scenes: [{ frameId: "frame-000", description: "夹具场景描述。",
      visibleElements: ["角色轮廓"], limitations: "单帧夹具。" }],
    findings, untested: ["其余关卡未测。"],
  };
}

type LedgerRow = AssetTruthLedger["rows"][number];

function fakeRow(objectId: string, verdict: AssetVerdict, nearestCall: LedgerRow["nearestCall"] = null): LedgerRow {
  return {
    objectId, requires: "asset", kind: "sprite", anchors: [`// obj:${objectId}`], anchorHits: [],
    nearestCall, windowAssetCalls: 0, windowPrimitiveCalls: 0, resolvedAsset: null,
    sourceRefs: [`src/render.ts#obj:${objectId}`], verdict,
    contractViolated: CONTRACT_VIOLATIONS.includes(verdict),
    conclusion: `夹具行 ${objectId} → ${verdict}。`, methods: [],
  };
}

/** 用真 Schema 校验夹具，避免测试自己漂移成不合法台账。 */
function fakeLedger(rows: LedgerRow[], targetId = TARGET): AssetTruthLedger {
  const violated = rows.filter(row => row.contractViolated).length;
  const findings = rows
    .filter(row => row.contractViolated)
    .map(row => ({
      fingerprint: sha256(`${targetId}:${row.objectId}:${row.verdict}`),
      code: row.verdict, severity: "high" as const, objectId: row.objectId,
      location: row.sourceRefs[0] ?? "", observed: row.conclusion,
      expected: "契约声明的接线方式与实际一致。",
      methods: ["按台账 sourceRefs 人工核对"], rootCauseConfirmed: false as const,
    }));
  return AssetTruthLedgerSchema.parse({
    version: "0.1", targetId, targetKind: "test-fixture", engine: "phaser",
    createdAt: new Date().toISOString(), contractSha256: "c".repeat(64), projectRoot: targetId,
    status: violated > 0 ? "issues-found" : "wired",
    summary: { objects: rows.length, wired: rows.length - violated, contractViolations: violated,
      unverified: 0, declaredPrimitive: 0, findings: findings.length, high: findings.length },
    rows,
    grounding: {
      nameLevel: rows.map(row => ({ objectId: row.objectId, grounded: false })),
      nameLevelCoverage: 0,
      screenLevel: { declared: false, available: false, reason: "本机没有屏幕接地适配器" },
      engineLevel: { declared: false, available: false, reason: "本机没有引擎接地适配器" },
      halted: true,
    },
    findings, comparison: null, elapsedMs: 0,
  });
}

const options = (overrides: Partial<CrossCheckOptions> = {}): CrossCheckOptions => ({
  targetId: TARGET, visionSource: { mode: "local-model", model: "vision-test-double" },
  ...overrides,
});

/** 被工具核实过「接线正常」的三个对象 + 一个真违规对象。 */
const ledger = () => fakeLedger([
  fakeRow("hero", "WIRED", { file: "src/render.ts", line: 42, lane: "asset", call: "add.sprite", textureKey: "hero" }),
  fakeRow("chest", "WIRED_WITH_PRIMITIVES"),
  fakeRow("tile", "PRIMITIVE_BY_DESIGN"),
  fakeRow("exit", "PRIMITIVE_INSTEAD_OF_ART", { file: "src/render.ts", line: 88, lane: "primitive", call: "fillRect", textureKey: null }),
]);

describe("X3 验收：注入 5 条假视觉结论，全部拦为 UNVERIFIED", () => {
  const fakes = [
    ["幻觉对象：点名一个台账里根本不存在的对象",
      claim({ id: "fake-dragon", subjectIds: ["dragonBoss"], observed: "画面里有一条龙缺贴图。" })],
    ["不点名：说不出是哪个对象，工具不替它猜",
      claim({ id: "fake-anonymous", subjectIds: [], observed: "画面某处缺美术。" })],
    ["布局结论：需要 T2 屏幕接地才能核实，接地道已停",
      claim({ id: "fake-layout", category: "layout", subjectIds: ["hero"], observed: "角色站的位置偏了。" })],
    ["交互结论：只有断言道能佐证，本次没有断言事实",
      claim({ id: "fake-interaction", category: "interaction", subjectIds: ["hero"], observed: "点击角色没有反应。" })],
    ["other 结论：没有任何工具道能佐证这一类",
      claim({ id: "fake-other", category: "other", subjectIds: ["chest"], observed: "整体观感不对。" })],
  ] as const;

  test.each(fakes)("%s → UNVERIFIED 且不得立项", async (_label, fake) => {
    const report = crossCheckClaims(review(fake), options({ ledger: ledger() }));
    expect(report.summary.claims).toBe(1);
    expect(report.claims[0]!.verdict).toBe("UNVERIFIED");
    expect(report.claims[0]!.mayOpenIssue).toBe(false);
    expect(report.summary.filed).toBe(0);
    expect(report.summary.unverified).toBe(1);
  });

  test("五条一起注入：0 条立项，5 条佐证不了，各自理由互不相同", () => {
    const report = crossCheckClaims(review(...fakes.map(item => item[1])), options({ ledger: ledger() }));
    expect(report.summary).toMatchObject({ claims: 5, filed: 0, unverified: 5, conflict: 0 });
    expect(report.claims.map(item => item.reasons[0])).toEqual([
      "OBJECT_NOT_IN_TOOL_EVIDENCE", "NO_SUBJECT_DECLARED", "NO_TOOL_LANE_FOR_CATEGORY",
      "NO_CORROBORATING_FACT", "NO_TOOL_LANE_FOR_CATEGORY",
    ]);
    for (const item of report.claims) expect(item.mayOpenIssue).toBe(false);
  });

  test("佐证不了 ≠ 没问题：每条 UNVERIFIED 都写明不立项也不代表画面正常", () => {
    const report = crossCheckClaims(review(...fakes.map(item => item[1])), options({ ledger: ledger() }));
    for (const item of report.claims) {
      expect(item.note).toContain("不立项");
      expect(item.note).toContain("不代表画面没问题");
    }
  });

  test("完全不给工具证据：一律 NO_TOOL_EVIDENCE_SUPPLIED，连真违规对象也佐证不了", () => {
    const report = crossCheckClaims(
      review(claim({ id: "no-evidence", subjectIds: ["exit"] })), options());
    expect(report.claims[0]!.verdict).toBe("UNVERIFIED");
    expect(report.claims[0]!.reasons).toContain("NO_TOOL_EVIDENCE_SUPPLIED");
    expect(report.toolEvidence.facts).toBe(0);
    expect(report.toolEvidence.assetLedger).toBeNull();
    // 没有台账就没有接地事实，只能按「接地道已停」处理，不许从 bounds 反推。
    expect(report.groundingHalted).toBe(true);
  });

  test("拿别的项目的台账佐证本项目画面 → EVIDENCE_TARGET_MISMATCH", () => {
    const report = crossCheckClaims(
      review(claim({ id: "cross-project", subjectIds: ["exit"] })),
      options({ ledger: fakeLedger([fakeRow("exit", "PRIMITIVE_INSTEAD_OF_ART")], "another-game") }));
    expect(report.claims[0]!.verdict).toBe("UNVERIFIED");
    expect(report.claims[0]!.reasons).toContain("EVIDENCE_TARGET_MISMATCH");
    expect(report.summary.filed).toBe(0);
  });
});

describe("真有工具证据时允许立项", () => {
  test("模型说「exit 是方块」，台账同一对象判 PRIMITIVE_INSTEAD_OF_ART → FILED", () => {
    const report = crossCheckClaims(
      review(claim({ id: "real-block", subjectIds: ["exit"], observed: "出口是一整块纯色方块。" })),
      options({ ledger: ledger() }));
    const filed = report.claims[0]!;
    expect(filed.verdict).toBe("FILED");
    expect(filed.reasons).toEqual(["CORROBORATED"]);
    expect(filed.mayOpenIssue).toBe(true);
    // 行判定与异常条目是两条独立事实，同一个码出现两次是正常的：C8 台账两处都记。
    expect(filed.supportingFacts.map(fact => fact.code)).toEqual([
      "PRIMITIVE_INSTEAD_OF_ART", "PRIMITIVE_INSTEAD_OF_ART",
    ]);
    expect(filed.supportingFacts[0]!).toMatchObject({ lane: "asset", objectId: "exit", code: "PRIMITIVE_INSTEAD_OF_ART" });
    expect(filed.supportingFacts[0]!.location).toBe("src/render.ts:88 fillRect()");
    expect(filed.contradictingFacts).toHaveLength(0);
    expect(filed.note).toContain("仍是待人工复核的候选");
    expect(report.summary.filed).toBe(1);
  });

  test("立项也不是确认缺陷：modelCalled=false、confirmedDefects=0 是硬不变量", () => {
    const report = crossCheckClaims(
      review(claim({ id: "real-block", subjectIds: ["exit"] })), options({ ledger: ledger() }));
    expect(report.modelCalled).toBe(false);
    expect(report.confirmedDefects).toBe(0);
  });

  test("设计不符类可由资产道的 PRIMITIVE_DECLARATION_MISMATCH 佐证", () => {
    const facts: ToolFact[] = [{
      lane: "asset", objectId: "tile", code: "PRIMITIVE_DECLARATION_MISMATCH", severity: "medium",
      location: "src/render.ts:60", observed: "契约要求美术，锚点窗口内最近的是图元调用。",
    }];
    const report = crossCheckClaims(
      review(claim({ id: "decl-mismatch", category: "design-mismatch", subjectIds: ["tile"] })),
      options({ facts }));
    expect(report.claims[0]!.verdict).toBe("FILED");
    expect(report.toolEvidence.lanes).toEqual(["asset"]);
  });

  test("交互类结论由断言道的 PATROL_ASSERTION_MISMATCH 佐证", () => {
    const facts: ToolFact[] = [{
      lane: "assertion", objectId: "hero", code: "PATROL_ASSERTION_MISMATCH", severity: "high",
      location: "plan.actions[3]", observed: "断言 #hero 可见失败：实际未找到该元素。",
    }];
    const report = crossCheckClaims(
      review(claim({ id: "interaction-real", category: "interaction", subjectIds: ["hero"],
        observed: "点击后角色没有任何变化。" })),
      options({ facts }));
    expect(report.claims[0]!.verdict).toBe("FILED");
  });

  test("「查不了」的台账行既不支持也不反驳：仍是 UNVERIFIED，不判 CONFLICT", () => {
    const report = crossCheckClaims(
      review(claim({ id: "unverified-row", subjectIds: ["dyn"], observed: "这个对象看起来缺美术。" })),
      options({ ledger: fakeLedger([fakeRow("dyn", "EXISTENCE_UNVERIFIED")]) }));
    expect(report.claims[0]!.verdict).toBe("UNVERIFIED");
    expect(report.claims[0]!.reasons).toEqual(["NO_CORROBORATING_FACT"]);
    expect(report.claims[0]!.supportingFacts).toEqual([]);
    expect(report.claims[0]!.contradictingFacts).toEqual([]);
  });

  test("全局事实（objectId=`*`）不替任何结论背书：结论必须点名对象", () => {
    const facts: ToolFact[] = [{
      lane: "asset", objectId: "*", code: "DUPLICATE_TEXTURE_KEY", severity: "high",
      location: "src/render.ts:12", observed: "同一 key 注册了两次，后者静默覆盖前者。",
    }];
    const report = crossCheckClaims(
      review(claim({ id: "global-cannot-corroborate", subjectIds: [] })), options({ facts }));
    expect(report.toolEvidence.knownObjectIds).toEqual([]);
    expect(report.claims[0]!.verdict).toBe("UNVERIFIED");
    expect(report.claims[0]!.reasons).toContain("NO_SUBJECT_DECLARED");
  });
});

describe("冲突时两边并排，交人裁决", () => {
  test("模型说「tile 缺美术」，契约声明它本来就是图元 → CONFLICT，不立项", () => {
    const report = crossCheckClaims(
      review(claim({ id: "conflict-tile", subjectIds: ["tile"], observed: "地面是一块方块，缺美术。" })),
      options({ ledger: ledger() }));
    const conflict = report.claims[0]!;
    expect(conflict.verdict).toBe("CONFLICT");
    expect(conflict.mayOpenIssue).toBe(false);
    expect(conflict.reasons).toContain("CONTRADICTED_BY_TOOL_EVIDENCE");
    expect(conflict.contradictingFacts).toHaveLength(1);
    expect(conflict.contradictingFacts[0]!.code).toBe("PRIMITIVE_BY_DESIGN");
    expect(conflict.supportingFacts).toHaveLength(0);
    expect(conflict.note).toContain("设计意图不是缺陷");
    expect(conflict.note).toContain("工具不代做美术决定");
    expect(report.summary.conflict).toBe(1);
  });

  test("接线正常的对象被说成缺美术 → CONFLICT，且报告同时留下模型原话与工具事实", () => {
    const report = crossCheckClaims(
      review(claim({ id: "conflict-hero", subjectIds: ["hero"], observed: "主角没有贴图，是纯色块。" })),
      options({ ledger: ledger() }));
    expect(report.claims[0]!.verdict).toBe("CONFLICT");
    const md = crossCheckMarkdown(report);
    expect(md).toContain("模型说：主角没有贴图，是纯色块。");
    expect(md).toContain("工具查到的（相反，与上面并排，不择一）");
    expect(md).toContain("`hero` WIRED");
    expect(md).toContain("src/render.ts:42 add.sprite()");
  });

  test("冲突不改工具结论也不改模型结论：两边字段都原样保留", () => {
    const report = crossCheckClaims(
      review(claim({ id: "conflict-hero", subjectIds: ["hero"], observed: "主角没有贴图，是纯色块。" })),
      options({ ledger: ledger() }));
    expect(report.claims[0]!.claim.observed).toBe("主角没有贴图，是纯色块。");
    expect(report.claims[0]!.contradictingFacts[0]!.observed).toContain("WIRED");
  });
});

describe("台账 → 工具级事实", () => {
  test("行判定与异常条目都进证据池，判定码原样保留", () => {
    const base = fakeLedger([fakeRow("exit", "PRIMITIVE_INSTEAD_OF_ART")]);
    const withFinding: AssetTruthLedger = AssetTruthLedgerSchema.parse({
      ...base,
      summary: { ...base.summary, findings: 1, high: 2 },
      findings: [{
        fingerprint: "d".repeat(64), code: "MISSING_ASSET_FILE", severity: "high", objectId: "exit",
        location: "public/assets/exit.png", observed: "契约要求该文件存在，实际磁盘上没有。",
        expected: "public/assets/exit.png 存在且哈希匹配。",
        methods: ["补上该文件", "或把契约改成不要求它"], rootCauseConfirmed: false,
      }],
    });
    const facts = assetLedgerToFacts(withFinding);
    expect(facts).toHaveLength(2);
    expect(facts.map(fact => fact.code)).toEqual(["PRIMITIVE_INSTEAD_OF_ART", "MISSING_ASSET_FILE"]);
    expect(facts.every(fact => fact.lane === "asset")).toBe(true);
    expect(facts[1]!.severity).toBe("high");
  });

  test("契约违反行标 high，其余标 info；不把「查不了」标成违规", () => {
    const facts = assetLedgerToFacts(fakeLedger([
      fakeRow("exit", "PRIMITIVE_INSTEAD_OF_ART"),
      fakeRow("hero", "WIRED"),
      fakeRow("dyn", "EXISTENCE_UNVERIFIED"),
    ]));
    expect(facts.slice(0, 3).map(fact => fact.severity)).toEqual(["high", "info", "info"]);
    // 只有违规行会额外生成异常条目；「查不了」不生成 —— 所以 UNVERIFIED 不会被当成违规事实。
    expect(facts.slice(3).map(fact => fact.objectId)).toEqual(["exit"]);
  });

  test("knownObjectIds 去重且来自行与事实两路", () => {
    const report = crossCheckClaims(review(), options({
      ledger: fakeLedger([fakeRow("hero", "WIRED")]),
      facts: [
        { lane: "asset", objectId: "hero", code: "WIRED", severity: "info", location: "", observed: "行事实。" },
        { lane: "assertion", objectId: "hud", code: "PATROL_ASSERTION_MISMATCH", severity: "high",
          location: "plan.actions[0]", observed: "断言失败。" },
      ],
    }));
    expect(report.toolEvidence.knownObjectIds).toEqual(["hero", "hud"]);
    expect(report.toolEvidence.lanes).toEqual(["asset", "assertion"]);
  });
});

describe("首次实测：对仓库真实 grid-fixture 台账跑 X3（视觉结论为注入的假结论）", () => {
  const realLedger = () => checkAssetTruth(gridContract, { root: repoRoot });

  test("5 条假结论全部 UNVERIFIED，真违规对象的结论 FILED，人声明的图元判 CONFLICT", async () => {
    const ledger = await realLedger();
    const report = crossCheckClaims(review(
      claim({ id: "fake-dragon", subjectIds: ["dragon"], observed: "画面里有一条龙缺贴图。" }),
      claim({ id: "fake-anonymous", subjectIds: [], observed: "某处缺美术。" }),
      claim({ id: "fake-layout", category: "layout", subjectIds: ["player"], observed: "主角站偏了。" }),
      claim({ id: "fake-input", category: "interaction", subjectIds: ["player"], observed: "点击没反应。" }),
      claim({ id: "fake-vibe", category: "other", subjectIds: ["chest"], observed: "整体观感不对。" }),
      // 真结论：契约要求美术，台账扫到 exit 实际是 fillRoundedRect 画的方块。
      claim({ id: "real-exit", subjectIds: ["exit"], observed: "出口是一整块圆角纯色方块。" }),
      // 冲突：tile 是人在契约里声明的图元（棋盘格底纹），模型却把它当缺美术。
      claim({ id: "conflict-tile", subjectIds: ["tile"], observed: "地面是棋盘格方块，缺美术。" }),
    ), options({ targetId: "grid-fixture", ledger }));

    expect(report.summary).toMatchObject({ claims: 7, filed: 1, unverified: 5, conflict: 1 });
    expect(report.claims.map(item => item.verdict)).toEqual([
      "UNVERIFIED", "UNVERIFIED", "UNVERIFIED", "UNVERIFIED", "UNVERIFIED", "FILED", "CONFLICT",
    ]);
    expect(report.claims[0]!.reasons).toContain("OBJECT_NOT_IN_TOOL_EVIDENCE");
    expect(report.claims.filter(item => item.mayOpenIssue).map(item => item.findingId)).toEqual(["real-exit"]);

    const filed = report.claims[5]!;
    expect(filed.supportingFacts[0]!.code).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(filed.supportingFacts[0]!.location).toContain("apps/grid-game/src/scene.ts:");

    const conflict = report.claims[6]!;
    expect(conflict.contradictingFacts[0]!.code).toBe("PRIMITIVE_BY_DESIGN");
    expect(conflict.note).toContain("设计意图不是缺陷");
    expect(crossCheckMarkdown(report)).toContain("工具不代做美术决定");
  });

  test("真实台账的接地道确实已停：X3 不给 bounds 任何证据效力", async () => {
    const report = crossCheckClaims(review(), options({ targetId: "grid-fixture", ledger: await realLedger() }));
    expect(report.groundingHalted).toBe(true);
    expect(report.toolEvidence.lanes).toEqual(["asset"]);
    expect(report.toolEvidence.knownObjectIds).toEqual(["player", "chest", "exit", "key", "wall", "tile"]);
  });
});

describe("报告与摘要", () => {
  test("没有候选结论时明说，不编造互证结果", () => {
    const report = crossCheckClaims(review(), options({ ledger: ledger() }));
    expect(report.summary).toMatchObject({ claims: 0, filed: 0, unverified: 0, conflict: 0 });
    const md = crossCheckMarkdown(report);
    expect(md).toContain("没有提出候选结论");
    expect(md).not.toContain("### f-1");
  });

  test("报告头写明接地道已停、bounds 不作证据、X3 自身不调模型", () => {
    const md = crossCheckMarkdown(crossCheckClaims(
      review(claim({ id: "real-block", subjectIds: ["exit"] })), options({ ledger: ledger() })));
    expect(md).toContain("## 视觉互证（X3）");
    expect(md).toContain("接地道已停止：true");
    expect(md).toContain("bounds 一律不作为证据");
    expect(md).toContain("X3 自身模型调用：0");
    expect(md).toContain("确认缺陷数：0");
    expect(md).toContain("资产台账 grid-lab（issues-found）");
  });

  test("一行摘要给出四件事：条数、三值分布、证据量、模型调用为 0", () => {
    const line = crossCheckSummaryLine(crossCheckClaims(
      review(claim({ id: "real-block", subjectIds: ["exit"] }),
        claim({ id: "fake-anonymous", subjectIds: [] })),
      options({ ledger: ledger() })));
    expect(line).toContain("2 条视觉结论");
    expect(line).toContain("可立项 1");
    expect(line).toContain("佐证不了 1");
    expect(line).toContain("冲突 0");
    expect(line).toContain("X3 模型调用 0");
  });

  test("三值互斥：每条结论恰好一个判定，计数之和等于条数", () => {
    const report = crossCheckClaims(review(
      claim({ id: "filed", subjectIds: ["exit"] }),
      claim({ id: "conflict", subjectIds: ["tile"] }),
      claim({ id: "unverified", subjectIds: ["nobody"] }),
    ), options({ ledger: ledger() }));
    expect(report.summary.claims).toBe(3);
    expect(report.summary.filed + report.summary.unverified + report.summary.conflict).toBe(3);
    expect(report.claims.map(item => item.verdict)).toEqual(["FILED", "CONFLICT", "UNVERIFIED"]);
    expect(report.claims.filter(item => item.mayOpenIssue).map(item => item.findingId)).toEqual(["filed"]);
  });
});
