import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  GATE_IDS,
  REVIEW_RULES,
  ReviewDecisionSchema,
  buildReview,
  listChains,
  renderReview,
  reviewSha256Of,
  runReview,
  validateRecord,
  type ReviewLedger,
} from "../packages/runner/src/review.ts";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const REPRO = "repro-aaaaaaaaaaaa";
const MINIMIZED = "repro-bbbbbbbbbbbb";

async function writeJson(dir: string, name: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), JSON.stringify(value, null, 2));
}

const l6Artifact = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  url: "http://127.0.0.1:8170/?level=6",
  success: true,
  trap: true,
  actions: [{ actionId: "a" }, { actionId: "b" }],
  observations: [{ actionId: "a" }, { actionId: "b" }],
  perf: { pass: true },
  ...overrides,
});

const verdict = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  reproId: REPRO,
  url: "http://127.0.0.1:8170/?level=6",
  state: "same",
  executed: 2,
  total: 2,
  matched: 2,
  divergenceIndex: null,
  detail: "全部 2 个可比步骤一致。",
  hashes: ["h1", "h2"],
  expectedHashes: ["h1", "h2"],
  positionReport: [{ step: 1, deltaMeters: 0.01 }, { step: 2, deltaMeters: 0 }],
  maxPositionDelta: 0.01,
  sampling: { degradedSteps: 0 },
  ...overrides,
});

const minimizeResult = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  mode: "deep",
  sourceId: REPRO,
  minimizedId: MINIMIZED,
  originalLength: 2,
  minimizedLength: 1,
  removedSteps: [2],
  evaluations: 3,
  verifiedSame: true,
  verificationState: "same",
  reason: "删除 1 步后仍达成目标且终态等价",
  ...overrides,
});

const verification = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  status: "PATCH_VALIDATED_PENDING_REVIEW",
  provenance: "deterministic-recipe (not AI)",
  acceptancePassed: true,
  originalReproduced: true,
  patchedReplayVerified: true,
  protectedFilesUnchanged: true,
  changeScope: { originalProjectWritten: false, artOrMapChanged: false, replacementFiles: 1 },
  patchFile: "patch.diff",
  ...overrides,
});

/** 一条完整缺陷链：l6 录制 → 重放 → 最小化 → 固化注册表。 */
async function seedChain(root: string): Promise<void> {
  await writeJson(join(root, "runs", "l6-1000"), "artifact.json", l6Artifact());
  await writeJson(join(root, "runs", "l6-1000"), "repro.json", {
    id: REPRO,
    target: { game: "grid-fixture", platform: "webgl" },
    expected: { outcome: "PASSED", ruleIds: ["r1"] },
    steps: [{ index: 1 }, { index: 2 }],
  });
  await writeJson(join(root, "runs", "repro-replay-2000"), "verdict.json", verdict());
  await writeJson(join(root, "runs", "repro-minimize-3000"), "result.json", minimizeResult());
  await writeJson(join(root, "runs", "repro-minimize-3000"), "minimized.json", { id: MINIMIZED });
  await writeJson(join(root, ".playraanger-local"), "repro-registry.json", {
    version: "1",
    cases: [{ id: REPRO, game: "grid-fixture", platform: "webgl", steps: 2, outcome: "PASSED", ruleIds: ["r1"], promotedAt: "2026-11-10T00:00:00.000Z" }],
  });
}

const build = (root: string): Promise<ReviewLedger> => buildReview(root, "runs", { chain: REPRO });
const gateOf = (ledger: ReviewLedger, id: string) => {
  const gate = ledger.gates.find(item => item.id === id);
  if (gate === undefined) throw new Error(`gate ${id} missing`);
  return gate;
};

describe("审查台（一条主张 × 两轴 × 反证）", () => {
  test("GATE_IDS 与裁决契约的枚举同源，规则非空", () => {
    expect([...GATE_IDS].sort()).toEqual([...ReviewDecisionSchema.shape.gate.options].sort());
    expect(REVIEW_RULES.length).toBeGreaterThan(0);
  });

  test("完整链：录制/重放/最小化/固化已验证，修复与回归如实写未验证", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const ledger = await build(root);
    expect(ledger.gates.map(gate => gate.id)).toEqual([...GATE_IDS]);
    for (const id of ["record", "replay", "minimize", "promote"] as const) {
      expect(gateOf(ledger, id).verdict).toBe("pass");
      expect(gateOf(ledger, id).confidence).toBe("verified");
    }
    expect(gateOf(ledger, "repair").confidence).toBe("unverified");
    expect(gateOf(ledger, "regression").confidence).toBe("unverified");
    expect(ledger.ruler?.steps.every(step => step.match === "same")).toBe(true);
    expect(ledger.fence).toBeNull();
  });

  test("观测没覆盖每个动作＝证据缺口：部分验证 + 反证命中，但不推翻 success", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "l6-1000"), "artifact.json", l6Artifact({ observations: [{ actionId: "a" }] }));
    const gate = gateOf(await build(root), "record");
    expect(gate.verdict).toBe("pass");
    expect(gate.confidence).toBe("partial");
    const hit = gate.falsifiers.find(item => item.state === "triggered");
    expect(hit?.detail).toContain("b");
  });

  test("只剩固化注册表（runs 被清理）：六关全部未验证，不拿注册表当过程证据", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await writeJson(join(root, ".playraanger-local"), "repro-registry.json", {
      version: "1",
      cases: [{ id: REPRO, game: "grid-fixture", platform: "webgl", steps: 2, outcome: "PASSED", ruleIds: ["r1"], promotedAt: "2026-11-10T00:00:00.000Z" }],
    });
    const ledger = await build(root);
    expect(ledger.chain.origin).toBe("registry");
    // 注册表本身就是 promote 的 L0：读得到且说 true＝「确知已固化」，已验证。
    // 其余五关没有过程证据，只能未验证——两轴在这里分得最清楚。
    expect(ledger.gates.filter(gate => gate.id !== "promote").every(gate => gate.confidence === "unverified")).toBe(true);
    expect(gateOf(ledger, "promote").confidence).toBe("verified");
    expect(gateOf(ledger, "promote").verdict).toBe("pass");
    expect(gateOf(ledger, "record").claim).toContain("未提供");
    expect(ledger.notes.join(" ")).toContain("注册表");
  });

  test("对齐尺标出分叉步；introduced 仍是「复现成功」而非健康", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "repro-replay-2000"), "verdict.json", verdict({
      state: "introduced", hashes: ["h1", "hX"], divergenceIndex: 1, matched: 1,
    }));
    const ledger = await build(root);
    expect(ledger.ruler?.divergenceIndex).toBe(1);
    expect(ledger.ruler?.steps[1]?.match).toBe("divergent");
    expect(gateOf(ledger, "replay").verdict).toBe("pass");
  });

  test("位置偏移再大也不参与判定：same + 无退化仍是已验证", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "repro-replay-2000"), "verdict.json", verdict({ maxPositionDelta: 9.5 }));
    const gate = gateOf(await build(root), "replay");
    expect(gate.confidence).toBe("verified");
    expect(gate.falsifiers.find(item => item.question.includes("位置偏移"))?.state).toBe("cleared");
  });

  test("采样退化＝哈希可信度打折：部分验证", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "repro-replay-2000"), "verdict.json", verdict({ sampling: { degradedSteps: 2 } }));
    expect(gateOf(await build(root), "replay").confidence).toBe("partial");
  });

  test("最小化后重放不 same＝主张被推翻", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "repro-minimize-3000"), "result.json", minimizeResult({ verifiedSame: false, verificationState: "introduced" }));
    expect(gateOf(await build(root), "minimize").verdict).toBe("fail");
  });

  test("越界尺：补丁只在隔离目录、不碰美术＝通过；碰美术＝反证命中", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const dir = join(root, "runs", "repair-4000");
    await writeJson(dir, "verification.json", verification({ reproId: REPRO }));
    await writeFile(join(dir, "patch.diff"), "--- a/chest.ts\n+++ b/chest.ts\n@@ -1 +1 @@\n-old\n+new\n");
    const clean = await build(root);
    expect(clean.fence?.artOrMapChanged).toBe(false);
    expect(clean.fence?.originalProjectWritten).toBe(false);
    expect(clean.fence?.patchTargets).toContain("b/chest.ts");
    expect(gateOf(clean, "repair").verdict).toBe("pass");
    expect(gateOf(clean, "repair").falsifiers.find(item => item.question.includes("AI"))?.state).toBe("cleared");

    await writeJson(dir, "verification.json", verification({ reproId: REPRO, changeScope: { originalProjectWritten: false, artOrMapChanged: true, replacementFiles: 1 } }));
    const dirty = await build(root);
    expect(gateOf(dirty, "repair").verdict).toBe("fail");
    expect(gateOf(dirty, "repair").falsifiers.some(item => item.state === "triggered")).toBe(true);
  });

  test("语料里有 repair 但缺 reproId＝身份缺口，不说「没修过」", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    await writeJson(join(root, "runs", "repair-4000"), "verification.json", verification());
    const gate = gateOf(await build(root), "repair");
    expect(gate.confidence).toBe("unverified");
    expect(gate.claim).toContain("归不到");
    expect(gate.falsifiers[0]?.state).toBe("unchecked");
  });

  test("审查记录六道校验：非法/跨链/过期/重复/凭空指认/驳回无理由", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const ledger = await build(root);
    const hash = reviewSha256Of(ledger);
    const basis = gateOf(ledger, "record").evidence[0]!;
    const decision = (overrides: Record<string, unknown> = {}) => ({
      gate: "record", decision: "accept",
      basis: { runId: basis.runId, file: basis.file, field: basis.field },
      note: "核对了 success 格。", reviewer: "hr173", at: "2026-11-12T00:00:00.000Z",
      ...overrides,
    });
    const record = (decisions: unknown[], overrides: Record<string, unknown> = {}) => ({
      version: "1", tool: "PlayRaanger", reproId: REPRO, reviewSha256: hash, decisions, ...overrides,
    });
    expect(() => validateRecord({}, ledger, hash)).toThrow("REVIEW_RECORD_INVALID");
    expect(() => validateRecord(record([decision()]), ledger, "0".repeat(64))).toThrow("REVIEW_RECORD_STALE");
    expect(() => validateRecord(record([decision()], { reproId: "repro-cccccccccccc" }), ledger, hash)).toThrow("REVIEW_RECORD_WRONG_CHAIN");
    expect(() => validateRecord(record([decision(), decision()]), ledger, hash)).toThrow("REVIEW_DECISION_DUPLICATE");
    expect(() => validateRecord(record([decision({ basis: { runId: basis.runId, file: basis.file, field: "no.such.field" } })]), ledger, hash)).toThrow("REVIEW_BASIS_UNKNOWN");
    expect(() => validateRecord(record([decision({ decision: "reject", note: "  " })]), ledger, hash)).toThrow("REVIEW_NOTE_REQUIRED");
    expect(validateRecord(record([decision()]), ledger, hash).decisions).toHaveLength(1);
  });

  test("指纹只绑证据：重生成不变，证据改一格才变", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const first = reviewSha256Of(await build(root));
    const second = reviewSha256Of(await build(root));
    expect(second).toBe(first);
    await writeJson(join(root, "runs", "l6-1000"), "artifact.json", l6Artifact({ trap: false }));
    expect(reviewSha256Of(await build(root))).not.toBe(first);
  });

  test("复跑命令指向盘上真实文件；l6 用 --url 而不是不存在的 --scenario", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const ledger = await build(root);
    const replayRerun = gateOf(ledger, "replay").rerun!;
    const path = replayRerun.split("repro replay ")[1]!;
    expect(existsSync(join(root, path))).toBe(true);
    const recordRerun = gateOf(ledger, "record").rerun!;
    expect(recordRerun).toContain("--url");
    expect(recordRerun).not.toContain("--scenario");
  });

  test("页面离线自足：CSP 禁外联、内嵌账本可解析、缺证据写未提供", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const ledger = await build(root);
    const hash = reviewSha256Of(ledger);
    const html = renderReview(ledger, hash);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/src="https?:/);
    expect(html).not.toMatch(/href="https?:/);
    const embedded = /<script id="review" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
    expect(embedded).not.toBeNull();
    const parsed = JSON.parse(embedded![1]!) as ReviewLedger & { reviewSha256: string };
    expect(parsed.reviewSha256).toBe(hash);
    expect(parsed.reproId).toBe(REPRO);
    expect(html).toContain("未提供");
    expect(html).toContain("G1 录制");
    expect(html).toContain("回放对齐尺");
    expect(html).toContain("越界尺");
  });

  test("离线闭环：页面记录存盘后回流，页面渲染出人工裁决", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const out = join(root, "runs", "review-x", "index.html");
    const first = await runReview(root, "runs", { chain: REPRO, out });
    expect(first.record).toBeNull();
    expect(existsSync(join(root, "runs", "review-x", "review.sha256"))).toBe(true);
    const ledger = JSON.parse(await readFile(first.reviewFile, "utf8")) as ReviewLedger;
    const basis = gateOf(ledger, "record").evidence[0]!;
    const recordPath = join(root, "record.json");
    await writeFile(recordPath, JSON.stringify({
      version: "1", tool: "PlayRaanger", reproId: REPRO, reviewSha256: first.reviewSha256,
      decisions: [{
        gate: "record", decision: "accept",
        basis: { runId: basis.runId, file: basis.file, field: basis.field },
        note: "核对过。", reviewer: "hr173", at: "2026-11-12T00:00:00.000Z",
      }],
    }));
    const second = await runReview(root, "runs", { chain: REPRO, out, record: recordPath });
    expect(second.record?.decisions).toBe(1);
    expect(second.reviewSha256).toBe(first.reviewSha256);
    const html = await readFile(out, "utf8");
    expect(html).toContain("已回流的人工裁决");
    expect(html).toContain("采纳");
    expect(html).toContain("hr173");
  });

  test("listChains 只读不写：链与看板同口径", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const before = await readdir(join(root, "runs"));
    const listing = await listChains(root, "runs", {});
    expect(listing.chains.map(chain => chain.reproId)).toContain(REPRO);
    expect(await readdir(join(root, "runs"))).toEqual(before);
  });

  test("空链报错而不是猜一条", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await mkdir(join(root, "runs"), { recursive: true });
    await expect(buildReview(root, "runs", { chain: "" })).rejects.toThrow("REVIEW_CHAIN_REQUIRED");
    await expect(buildReview(root, "runs", { chain: REPRO })).rejects.toThrow("REVIEW_CHAIN_NOT_FOUND");
  });

  test("证据格哈希等于文件真实 sha256（可一路点回原始产物）", async () => {
    const root = await mkdtemp(join(tmpdir(), "review-"));
    await seedChain(root);
    const ledger = await build(root);
    const cell = gateOf(ledger, "replay").evidence[0]!;
    const text = await readFile(join(root, "runs", cell.runId, cell.file), "utf8");
    expect(cell.sha256).toBe(sha256(text));
  });
});