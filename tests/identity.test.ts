import { describe, expect, test } from "vitest";
import { BuildInfoSchema } from "../packages/protocol/src/index.ts";
import {
  emptyIdentity,
  identityFiles,
  identityLabel,
  isIdentified,
  matchFilters,
  readIdentity,
  type RunIdentity,
} from "../packages/runner/src/identity.ts";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);

/** 假 Reader：只认给定的文件，其余返回 null（等价于 ENOENT）。 */
function reader(files: Record<string, unknown>): { read: (file: string) => Promise<unknown | null>; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    read: async (file: string) => {
      calls.push(file);
      return files[file] ?? null;
    },
  };
}

const withFields = (overrides: Partial<RunIdentity>): RunIdentity => ({ ...emptyIdentity(), ...overrides });

describe("运行身份提取（不猜、不混、可追）", () => {
  test("build_info.json：项目/构建/commit/平台都能读出，并记下来源", async () => {
    const fake = reader({
      "build_info.json": {
        protocolVersion: "0.1", gameId: "grid-fixture", buildHash: HASH,
        commit: "5549a53", platform: "webgl", engine: "phaser",
      },
    });
    const identity = await readIdentity("case", fake.read);
    expect(identity.projectId).toBe("grid-fixture");
    expect(identity.buildHash).toBe(HASH);
    expect(identity.commit).toBe("5549a53");
    expect(identity.platform).toBe("webgl");
    expect(identity.sources).toEqual(["build_info.json:buildHash", "build_info.json:commit", "build_info.json:gameId", "build_info.json:platform"]);
    expect(isIdentified(identity)).toBe(true);
  });

  test("commit 为 null（工作树脏）时不编一个出来", async () => {
    const fake = reader({ "build_info.json": { gameId: "grid-fixture", buildHash: HASH, commit: null } });
    const identity = await readIdentity("case", fake.read);
    expect(identity.commit).toBeNull();
    expect(identity.projectId).toBe("grid-fixture");
    expect(identity.sources).not.toContain("build_info.json:commit");
  });

  test("格式不对的值直接丢弃：buildHash 非 64 位十六进制、commit 带非十六进制字符", async () => {
    const fake = reader({
      "manifest.json": { buildInfo: { gameId: "grid-fixture", buildHash: "not-a-hash", commit: "HEAD@{1}", platform: "webgl" } },
    });
    const identity = await readIdentity("freeze", fake.read);
    expect(identity.buildHash).toBeNull();
    expect(identity.commit).toBeNull();
    expect(identity.projectId).toBe("grid-fixture");
  });

  test("repro.json：id 是缺陷身份，target.game 是项目，expected.ruleIds 是规则", async () => {
    const fake = reader({
      "repro.json": {
        id: "repro-bc0195faaa88", target: { game: "l6", platform: "webgl", buildHash: HASH },
        expected: { ruleIds: ["l6.sequence_valid", "l6.decoy_trap"] }, steps: [],
      },
    });
    const identity = await readIdentity("l6", fake.read);
    expect(identity.reproId).toBe("repro-bc0195faaa88");
    expect(identity.minimizedReproId).toBeNull();
    expect(identity.projectId).toBe("l6");
    expect(identity.ruleIds).toEqual(["l6.sequence_valid", "l6.decoy_trap"]);
  });

  test("minimized.json 的 id 记成 minimizedReproId，不当作源缺陷 id", async () => {
    const fake = reader({
      "result.json": { verifiedSame: true, sourceId: "repro-bc0195faaa88", minimizedId: "repro-1a2b3c" },
      "minimized.json": { id: "repro-1a2b3c", target: { game: "l6" } },
    });
    const identity = await readIdentity("repro-minimize", fake.read);
    expect(identity.reproId).toBe("repro-bc0195faaa88");
    expect(identity.minimizedReproId).toBe("repro-1a2b3c");
  });

  test("repro-replay 用 verdict.json 的 reproId 挂到同一条链上", async () => {
    const fake = reader({ "verdict.json": { reproId: "repro-bc0195faaa88", state: "same", matched: 6, total: 6 } });
    const identity = await readIdentity("repro-replay", fake.read);
    expect(identity.reproId).toBe("repro-bc0195faaa88");
  });

  test("契约/范围哈希与规则包版本：判定标准的身份", async () => {
    const asset = reader({ "ledger.json": { status: "wired", targetId: "grid-fixture", contractSha256: HASH } });
    expect((await readIdentity("asset-truth", asset.read)).contractSha256).toBe(HASH);

    const coverage = reader({ "report.json": { status: "covered", targetId: "grid-fixture", scopeSha256: OTHER, packId: "pack-2026-11-09" } });
    const identity = await readIdentity("coverage", coverage.read);
    expect(identity.scopeSha256).toBe(OTHER);
    expect(identity.ruleVersion).toBe("pack-2026-11-09");
  });

  test("同名字段第一个非空值胜出，后面的文件不覆盖", async () => {
    const fake = reader({
      "build_info.json": { gameId: "first", buildHash: HASH },
      "manifest.json": { buildInfo: { gameId: "second", buildHash: OTHER } },
    });
    const identity = await readIdentity("case", fake.read);
    expect(identity.projectId).toBe("first");
    expect(identity.buildHash).toBe(HASH);
  });

  test("认不出的类型不读任何文件，身份全空——不拿目录名顶替", async () => {
    const fake = reader({ "build_info.json": { gameId: "grid-fixture" } });
    expect(identityFiles("other")).toEqual([]);
    const identity = await readIdentity("other", fake.read);
    expect(identity).toEqual(emptyIdentity());
    expect(fake.calls).toEqual([]);
    expect(isIdentified(identity)).toBe(false);
    expect(identityLabel(identity)).toBeNull();
  });

  test("只有分母哈希也算认得出身份（coverage 没有 gameId 的情况）", async () => {
    expect(isIdentified(withFields({ scopeSha256: HASH }))).toBe(true);
    expect(isIdentified(withFields({ ruleIds: ["x"] }))).toBe(false);
  });

  test("identityLabel 给一行可读摘要", () => {
    expect(identityLabel(withFields({ projectId: "l6", buildHash: HASH, commit: "5549a53", ruleVersion: "pack-1" })))
      .toBe(`l6 · build ${HASH.slice(0, 12)} · commit 5549a53 · rules pack-1`);
    expect(identityLabel(withFields({ projectId: "l6" }))).toBe("l6");
  });

  test("宿主机 platform（win32-x64）不当作构建平台", async () => {
    const check = reader({ "meta.json": { ok: true, node: "v24.20.0", platform: "win32-x64", cwd: "D:\\x" } });
    expect(identityFiles("check")).toEqual([]);
    expect(await readIdentity("check", check.read)).toEqual(emptyIdentity());

    const freeze = reader({ "manifest.json": { ok: true, version: "0.1.0", gitRev: "850bd1a45125", platform: "win32-x64" } });
    const identity = await readIdentity("freeze", freeze.read);
    expect(identity.commit).toBe("850bd1a45125");
    expect(identity.platform).toBeNull();
  });

  test("构建平台词表与协议一致，另认 repro matrix 真实写过的 desktop", async () => {
    for (const platform of BuildInfoSchema.shape.platform.options) {
      const fake = reader({ "report.json": { targetId: "grid-fixture", platform } });
      expect((await readIdentity("coverage", fake.read)).platform).toBe(platform);
    }
    const matrix = reader({ "matrix.json": { reproId: "repro-aaaaaa", platform: "desktop" } });
    expect((await readIdentity("matrix", matrix.read)).platform).toBe("desktop");
  });

  test("顶层 gameId / projectId 也是项目身份（determinism / tuning / watch）", async () => {
    const determinism = reader({ "report.json": { gameId: "grid-fixture", scenario: "duplicate-reward", deterministic: true } });
    const first = await readIdentity("determinism", determinism.read);
    expect(first.projectId).toBe("grid-fixture");
    expect(first.sources).toContain("report.json:gameId");

    const tuning = reader({ "matrix.json": { seed: 20261112, gameId: "grid-fixture", modes: [] } });
    expect((await readIdentity("tuning", tuning.read)).projectId).toBe("grid-fixture");

    const watch = reader({ "watch.json": { projectId: "demo", projectRoot: "D:\\x", seconds: 3 } });
    expect((await readIdentity("watch", watch.read)).projectId).toBe("demo");
  });

  test("journal 只写 initial_state.json，没有身份可读——不做无谓的失败读取", async () => {
    expect(identityFiles("journal")).toEqual([]);
    expect(identityFiles("repair")).toEqual(["build_info.json", "verification.json"]);
    const oldRepair = reader({ "case.json": { initial: { state: { episodeId: "not-a-project" } } },
      "verification.json": { status: "PATCH_VALIDATED_PENDING_REVIEW" } });
    expect((await readIdentity("repair", oldRepair.read)).projectId).toBeNull();
  });
  test("新 repair 读取原包的构建身份，而不是从状态 episodeId 猜", async () => {
    const fake = reader({ "build_info.json": { gameId: "grid-maze", buildHash: HASH, platform: "webgl", commit: null },
      "verification.json": { ruleVersion: "chest-v1", sourceEpisodeSha256: OTHER } });
    const identity = await readIdentity("repair", fake.read);
    expect(identity.projectId).toBe("grid-maze");
    expect(identity.buildHash).toBe(HASH);
    expect(identity.ruleVersion).toBe("chest-v1");
    expect(identity.sources).toContain("build_info.json:gameId");
  });
});

describe("过滤三态：认不出身份不等于不命中，也不等于命中", () => {
  test("没有过滤条件时一律 match", () => {
    expect(matchFilters(emptyIdentity(), {})).toBe("match");
    expect(matchFilters(emptyIdentity(), { project: "", build: "  " })).toBe("match");
  });

  test("项目命中 / 不命中 / 认不出", () => {
    expect(matchFilters(withFields({ projectId: "l6" }), { project: "l6" })).toBe("match");
    expect(matchFilters(withFields({ projectId: "grid-fixture" }), { project: "l6" })).toBe("mismatch");
    expect(matchFilters(withFields({ buildHash: HASH }), { project: "l6" })).toBe("unidentified");
  });

  test("构建按 buildHash 或 commit 前缀匹配，大小写不敏感", () => {
    expect(matchFilters(withFields({ buildHash: HASH }), { build: HASH.slice(0, 8).toUpperCase() })).toBe("match");
    expect(matchFilters(withFields({ commit: "5549a53" }), { build: "5549A5" })).toBe("match");
    expect(matchFilters(withFields({ buildHash: HASH }), { build: "c".repeat(8) })).toBe("mismatch");
    expect(matchFilters(withFields({ projectId: "l6" }), { build: "5549a53" })).toBe("unidentified");
  });

  test("两个条件同时给：任一 mismatch 就判 mismatch，不给 unidentified 兜底", () => {
    expect(matchFilters(withFields({ projectId: "l6", buildHash: HASH }), { project: "l6", build: HASH.slice(0, 8) })).toBe("match");
    expect(matchFilters(withFields({ projectId: "l6", buildHash: OTHER }), { project: "l6", build: HASH.slice(0, 8) })).toBe("mismatch");
    expect(matchFilters(withFields({ projectId: "grid-fixture", buildHash: HASH }), { project: "l6", build: HASH.slice(0, 8) })).toBe("mismatch");
    expect(matchFilters(emptyIdentity(), { project: "l6", build: HASH.slice(0, 8) })).toBe("unidentified");
  });
});
