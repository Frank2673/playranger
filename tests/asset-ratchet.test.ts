import { describe, expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import {
  APPROVAL_MAX_HORIZON_DAYS, checkRatchet, draftApprovals, localDay, ratchetMarkdown,
  ratchetSummaryLine, type RatchetInput,
} from "../packages/runner/src/asset-ratchet.ts";
import {
  CONTRACT_VIOLATIONS, checkAssetTruth, type AssetLedgerRow, type AssetVerdict,
} from "../packages/runner/src/asset-truth.ts";
import { AssetContractSchema } from "../packages/runner/src/asset-contract.ts";
import gridContract from "../examples/asset-contract-grid-game.json";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const TARGET = "grid-fixture";
const CONTRACT = "b".repeat(64);
const TODAY = "2026-11-10";

function row(objectId: string, verdict: AssetVerdict, line = 10): AssetLedgerRow {
  return {
    objectId,
    requires: "asset",
    kind: "sprite",
    verdict,
    contractViolated: CONTRACT_VIOLATIONS.includes(verdict),
    anchors: [`anchor:${objectId}`],
    anchorHits: [{ file: "src/scene.ts", line, anchor: `anchor:${objectId}` }],
    nearestCall: {
      file: "src/scene.ts",
      line,
      lane: verdict === "WIRED" ? "asset" : "primitive",
      call: verdict === "WIRED" ? "add.image" : "fillRoundedRect",
      textureKey: null,
    },
    windowAssetCalls: verdict === "WIRED" ? 1 : 0,
    windowPrimitiveCalls: verdict === "WIRED" ? 0 : 1,
    resolvedAsset: null,
    sourceRefs: ["src/scene.ts"],
    conclusion: "测试夹具",
    methods: [],
  };
}

function ledger(rows: AssetLedgerRow[]): RatchetInput {
  return { targetId: TARGET, contractSha256: CONTRACT, rows };
}

function approval(overrides: Record<string, unknown> = {}) {
  return {
    objectId: "exit",
    verdict: "PRIMITIVE_INSTEAD_OF_ART",
    reason: "美术排期在十二月，先欠着",
    owner: "art-lead",
    expiresOn: "2026-12-31",
    evidenceLocation: "",
    ...overrides,
  };
}

function approvalsFile(entries: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    version: "0.1",
    status: "approved",
    targetId: TARGET,
    contractSha256: CONTRACT,
    approvedOn: "2026-11-01",
    approvals: entries,
    ...overrides,
  };
}

describe("获批的欠债不再阻断，但棘轮只往一个方向转", () => {
  test("单条违反获批后棘轮守住，且不冒充验证过", () => {
    const report = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
      approvalsFile([approval()]),
      { today: TODAY },
    );
    expect(report.status).toBe("ratchet-holds");
    expect(report.blocking).toBe(false);
    expect(report.counts).toMatchObject({ approved: 1, newDebt: 0, blocking: 0 });
    expect(report.items[0]!.state).toBe("APPROVED");
    expect(report.modelCalled).toBe(false);
    expect(report.sourceModified).toBe(false);
    expect(report.checkedOn).toBe(TODAY);
  });

  test("没有批准覆盖的违反一律 NEW 并阻断", () => {
    const report = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART"), row("key", "UNRESOLVED_TEXTURE_KEY")]),
      approvalsFile([approval()]),
      { today: TODAY },
    );
    expect(report.status).toBe("ratchet-breached");
    expect(report.counts).toMatchObject({ approved: 1, newDebt: 1, blocking: 1 });
    expect(report.items.find(item => item.objectId === "key")!.state).toBe("NEW");
    expect(report.items.find(item => item.objectId === "key")!.blocking).toBe(true);
  });

  test("到期当天仍有效，次日失效", () => {
    const onExpiry = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
      approvalsFile([approval({ expiresOn: "2026-11-10" })]),
      { today: TODAY },
    );
    expect(onExpiry.items[0]!.state).toBe("APPROVED");
    expect(onExpiry.blocking).toBe(false);

    const nextDay = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
      approvalsFile([approval({ expiresOn: "2026-11-10" })]),
      { today: "2026-11-11" },
    );
    expect(nextDay.items[0]!.state).toBe("EXPIRED");
    expect(nextDay.blocking).toBe(true);
    expect(nextDay.items[0]!.note).toContain("2026-11-10");
  });

  test("批过的问题修好了 → BURNED_DOWN，不阻断，但要求回收条目", () => {
    const report = checkRatchet(
      ledger([row("exit", "WIRED")]),
      approvalsFile([approval()]),
      { today: TODAY },
    );
    expect(report.status).toBe("ratchet-holds");
    expect(report.items[0]!.state).toBe("BURNED_DOWN");
    expect(report.counts.burnedDown).toBe(1);
    expect(report.items[0]!.note).toContain("删掉");
  });

  test("判定形态变了 → CHANGED，按新债算，两种判定都写进说明", () => {
    const report = checkRatchet(
      ledger([row("exit", "MISSING_ASSET_FILE")]),
      approvalsFile([approval()]),
      { today: TODAY },
    );
    expect(report.items[0]!.state).toBe("CHANGED");
    expect(report.items[0]!.blocking).toBe(true);
    expect(report.items[0]!.approvedVerdict).toBe("PRIMITIVE_INSTEAD_OF_ART");
    expect(report.items[0]!.note).toContain("PRIMITIVE_INSTEAD_OF_ART");
    expect(report.items[0]!.note).toContain("MISSING_ASSET_FILE");
  });

  test("查不了 → UNVERIFIED，不进阻断，但摘要仍要写清它置红", () => {
    const report = checkRatchet(
      ledger([row("exit", "EXISTENCE_UNVERIFIED")]),
      approvalsFile([]),
      { today: TODAY },
    );
    expect(report.status).toBe("ratchet-holds");
    expect(report.items[0]!.state).toBe("UNVERIFIED");
    expect(report.counts.unverified).toBe(1);
    expect(ratchetSummaryLine(report)).toContain("查不了不等于通过");
  });

  test("证据位置挪了仍放行，但必须提示复核", () => {
    const report = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART", 210)]),
      approvalsFile([approval({ evidenceLocation: "src/scene.ts:88 fillRoundedRect()" })]),
      { today: TODAY },
    );
    expect(report.items[0]!.state).toBe("APPROVED");
    expect(report.items[0]!.evidenceMoved).toBe(true);
    expect(report.items[0]!.note).toContain("证据位置已变");
  });
});

describe("批准文件的口径在加载期就拒绝，不留到事后", () => {
  const cases: { name: string; run: () => unknown; code: RegExp }[] = [
    {
      name: "不能批准「查不了」",
      run: () => checkRatchet(ledger([row("exit", "EXISTENCE_UNVERIFIED")]),
        approvalsFile([approval({ verdict: "EXISTENCE_UNVERIFIED" })]), { today: TODAY }),
      code: /APPROVAL_CANNOT_COVER_UNVERIFIED/,
    },
    {
      name: "不能批准通过态",
      run: () => checkRatchet(ledger([row("exit", "WIRED")]),
        approvalsFile([approval({ verdict: "WIRED" })]), { today: TODAY }),
      code: /APPROVAL_NOT_A_DEBT/,
    },
    {
      name: "契约哈希不符",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval()], { contractSha256: "c".repeat(64) }), { today: TODAY }),
      code: /APPROVALS_CONTRACT_MISMATCH/,
    },
    {
      name: "targetId 不符",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval()], { targetId: "another-game" }), { today: TODAY }),
      code: /APPROVALS_TARGET_MISMATCH/,
    },
    {
      name: `有效期超过 ${APPROVAL_MAX_HORIZON_DAYS} 天`,
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ expiresOn: "2027-11-02" })]), { today: TODAY }),
      code: /APPROVAL_HORIZON_TOO_LONG/,
    },
    {
      name: "到期日不晚于批准日",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ expiresOn: "2026-11-01" })]), { today: TODAY }),
      code: /APPROVAL_EXPIRY_INVALID/,
    },
    {
      name: "格式对但日子不存在",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ expiresOn: "2026-02-31" })]), { today: TODAY }),
      code: /APPROVAL_EXPIRY_INVALID/,
    },
    {
      name: "占位理由",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ reason: "temporary" })]), { today: TODAY }),
      code: /APPROVAL_REASON_PLACEHOLDER/,
    },
    {
      name: "纯重复字符理由",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ reason: "aaaaaaaaaa" })]), { today: TODAY }),
      code: /APPROVAL_REASON_PLACEHOLDER/,
    },
    {
      name: "未知对象（不能预先批准）",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ objectId: "dragon" })]), { today: TODAY }),
      code: /APPROVAL_OBJECT_UNKNOWN/,
    },
    {
      name: "同一对象批了两次",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval(), approval()]), { today: TODAY }),
      code: /APPROVALS_DUPLICATE/,
    },
    {
      name: "缺 owner",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval({ owner: undefined })]), { today: TODAY }),
      code: /APPROVALS_INVALID/,
    },
    {
      name: "不认未来的批准日",
      run: () => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]),
        approvalsFile([approval()], { approvedOn: "2027-01-01" }), { today: TODAY }),
      code: /APPROVALS_FUTURE/,
    },
  ];

  for (const item of cases) {
    test(item.name, () => {
      expect(item.run).toThrow(item.code);
    });
  }

  test("草稿文件直接被拒 —— 工具不出批准，只出草稿", () => {
    const draft = draftApprovals(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]), TODAY);
    expect(draft.status).toBe("draft");
    expect(() => checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]), draft, { today: TODAY }))
      .toThrow(/APPROVALS_DRAFT_NOT_ACCEPTED/);
  });
});

describe("草稿与报告", () => {
  test("草稿只列契约违反，字段留空，等人补", () => {
    const draft = draftApprovals(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART"), row("beast", "WIRED"), row("skin", "MISSING_ASSET_FILE")]),
      TODAY,
    );
    expect(draft.approvals.map(entry => entry.objectId)).toEqual(["exit", "skin"]);
    for (const entry of draft.approvals) {
      expect(entry.reason).toBe("");
      expect(entry.owner).toBe("");
      expect(entry.expiresOn).toBe("");
    }
    expect(draft.note).toContain("不是批准");
  });

  test("markdown 写出账面、逐项与两条硬边界", () => {
    const report = checkRatchet(
      ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART"), row("key", "ANCHOR_NOT_FOUND")]),
      approvalsFile([approval()]),
      { today: TODAY },
    );
    const markdown = ratchetMarkdown(report);
    expect(markdown).toContain("棘轮被突破");
    expect(markdown).toContain("已批准 1｜新增 1");
    expect(markdown).toContain("| `exit` | APPROVED |");
    expect(markdown).toContain("`EXISTENCE_UNVERIFIED` 永远不能进批准文件");
    expect(markdown).toContain("工具只生成草稿，不生成批准");
  });

  test("摘要三态：突破 / 守住但有未核实 / 干净守住", () => {
    const breached = checkRatchet(ledger([row("exit", "PRIMITIVE_INSTEAD_OF_ART")]), approvalsFile([]), { today: TODAY });
    expect(ratchetSummaryLine(breached)).toContain("被突破");

    const withUnknown = checkRatchet(ledger([row("exit", "EXISTENCE_UNVERIFIED")]), approvalsFile([]), { today: TODAY });
    expect(ratchetSummaryLine(withUnknown)).toContain("仍置红");

    const clean = checkRatchet(ledger([row("exit", "WIRED")]), approvalsFile([approval()]), { today: TODAY });
    expect(ratchetSummaryLine(clean)).toContain("无未核实项");
  });

  test("localDay 产出本地民用日期", () => {
    expect(localDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("真实台账：仓库 grid 契约上的棘轮实测", () => {
  test("全部欠债获批 → 守住；少批一条 → 突破", async () => {
    const contract = AssetContractSchema.parse(gridContract);
    const real = await checkAssetTruth(contract, { root: repoRoot });
    expect(real.summary.contractViolations).toBeGreaterThan(0);

    const draft = draftApprovals(real, TODAY);
    expect(draft.approvals.length).toBe(real.summary.contractViolations);

    const filled = draft.approvals.map(entry => ({
      ...entry,
      reason: `已知欠债：${entry.objectId} 当前为 ${entry.verdict}，美术排期未到`,
      owner: "art-lead",
      expiresOn: "2026-12-31",
    }));
    const held = checkRatchet(real, approvalsFile(filled, { contractSha256: real.contractSha256 }), { today: TODAY });
    expect(held.status).toBe("ratchet-holds");
    expect(held.counts.approved).toBe(filled.length);
    expect(held.counts.unverified).toBe(real.summary.unverified);

    const partial = checkRatchet(
      real,
      approvalsFile(filled.slice(0, -1), { contractSha256: real.contractSha256 }),
      { today: TODAY },
    );
    expect(partial.status).toBe("ratchet-breached");
    expect(partial.counts.newDebt).toBe(1);
  });
});
