import { describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SessionService } from "../packages/runner/src/session-service.ts";
import { buildLinkage, linkageSha256, stringifyLinkage, writeLinkage } from "../packages/runner/src/linkage.ts";
import { modelBuildHash, sha256 } from "../packages/runner/src/artifact.ts";

const root = process.cwd();
const request = {
  gameId: "grid-fixture", targetKind: "test-fixture", provider: "baseline",
  scenario: "duplicate-reward", maxActions: 30, maxModelCalls: 30, maxMs: 5000,
} as const;

/** 用真实控制服务生成一套会话产物（case 通过 readArtifact 校验）。 */
async function makeSession(): Promise<{ output: string; sessionId: string; caseId: string }> {
  const output = await mkdtemp(join(tmpdir(), "playraanger-linkage-"));
  const service = new SessionService(root, output);
  const started = await service.start(request);
  const done = await service.wait(started.id);
  await service.close();
  if (!done.caseId) throw new Error("expected caseId");
  return { output, sessionId: started.id, caseId: done.caseId };
}

const writeJson = (path: string, value: unknown): Promise<void> =>
  writeFile(path, JSON.stringify(value, null, 2), "utf8");

describe("新多轮关联视图 linkage（保持分区、零侵入）", () => {
  test("① 真实会话产物推导出正确的 caseLinks / defectLinks 字段", async () => {
    const { output, sessionId, caseId } = await makeSession();
    const doc = await buildLinkage(sessionId, root, output);
    expect(doc.schemaVersion).toBe("1.0");
    expect(doc.sessionId).toBe(sessionId);
    expect(doc.sourceRunId).toBe(sessionId);
    expect(doc.gameId).toBe("grid-fixture");
    expect(doc.buildHash).toBe(await modelBuildHash(root));
    expect(doc.ruleVersion).toBe("chest-v1");
    expect(doc.provider.mode).toBe("baseline");

    expect(doc.caseLinks).toHaveLength(1);
    const link = doc.caseLinks[0]!;
    expect(link.caseId).toBe(caseId);
    expect(link.verified).toBe(true);
    const caseDir = join(output, caseId);
    expect(link.evidenceSha256).toBe(sha256(await readFile(join(caseDir, "result.json"), "utf8")));
    expect(link.buildHash).toBe(doc.buildHash);

    expect(doc.defectLinks).toHaveLength(1);
    expect(doc.defectLinks[0]!.ruleIds).toContain("chest.reward.once");
    expect(doc.defectLinks[0]!.source).toContain("completion.json:defect");
  });

  test("② 两协议字段分开：gridReplay 有值、webglReplay=null，且无任何相加/汇总字段", async () => {
    const { output, sessionId } = await makeSession();
    const doc = await buildLinkage(sessionId, root, output);
    expect(doc.gridReplay).not.toBeNull();
    expect(doc.gridReplay).toMatchObject({ reproduced: true, divergenceIndex: null, completed: true });
    expect(doc.webglReplay).toBeNull();

    const expectedKeys = [
      "schemaVersion", "sessionId", "sourceRunId", "gameId", "buildHash", "ruleVersion",
      "provider", "caseLinks", "defectLinks", "gridReplay", "webglReplay",
      "identityStatus", "derivedFields", "note",
    ].sort();
    expect(Object.keys(doc).sort()).toEqual(expectedKeys);
    // 没有任何把两者相加/统一统计的字段。
    const forbidden = ["replayConsistent", "replaySame", "combined", "sumReplay", "totalReplay", "unified"];
    for (const key of forbidden) expect(Object.keys(doc)).not.toContain(key);
  });

  test("③ 篡改 case result.json → verified=false，不谎称通过", async () => {
    const { output, sessionId, caseId } = await makeSession();
    // 尾部加空白改变内容哈希，但仍是合法 JSON —— 专门触发 readArtifact 的逐文件哈希校验。
    const resultPath = join(output, caseId, "result.json");
    await writeFile(resultPath, (await readFile(resultPath, "utf8")) + "\n", "utf8");
    const doc = await buildLinkage(sessionId, root, output);
    const link = doc.caseLinks[0]!;
    expect(link.verified).toBe(false);
    expect(link.evidenceSha256).not.toBeNull();
    expect(doc.note).toContain("完整性校验失败");
    expect(doc.note).toContain("verified=false");
    expect(doc.identityStatus).not.toBe("linked");
  });

  test("④ 读不到身份 → null + identity-unknown + derivedFields，不伪造", async () => {
    const output = await mkdtemp(join(tmpdir(), "playraanger-linkage-empty-"));
    const sessionId = `session-${randomUUID()}`;
    await mkdir(join(output, sessionId));
    const doc = await buildLinkage(sessionId, root, output);
    expect(doc.gameId).toBeNull();
    expect(doc.buildHash).toBeNull();
    expect(doc.ruleVersion).toBeNull();
    expect(doc.caseLinks).toEqual([]);
    expect(doc.identityStatus).toBe("identity-unknown");
    expect(doc.derivedFields).toContain("gameId");
    expect(doc.derivedFields).toContain("buildHash");
  });

  test("⑤ 同一缺陷跨多轮归并为一个 defectLink", async () => {
    const output = await mkdtemp(join(tmpdir(), "playraanger-linkage-rounds-"));
    const sessionId = `session-${randomUUID()}`;
    const sessionDir = join(output, sessionId);
    await mkdir(sessionDir);
    await writeJson(join(sessionDir, "build_info.json"), {
      buildHash: "a".repeat(64), gameId: "grid-fixture",
    });
    await writeJson(join(sessionDir, "request.json"), {
      request: { gameId: "grid-fixture", scenario: "duplicate-reward", provider: "baseline" },
      provider: { mode: "baseline", model: "rule-explorer-v1 (not AI)" },
    });
    const case1 = `case-${randomUUID()}`;
    const case2 = `case-${randomUUID()}`;
    await writeJson(join(sessionDir, "campaign.json"), {
      caseIds: [case1, case2], rounds: 2, sourceEditing: false,
    });
    const completion = (caseId: string) => ({
      caseId, outcome: "DEFECT_CONFIRMED",
      provider: { mode: "baseline", model: "rule-explorer-v1 (not AI)" },
      replay: { completed: true, reproduced: true, divergenceIndex: null },
      defect: { kind: "disclosed-fixture-defect", ruleIds: ["chest.reward.once", "chest.reward.once"] },
      interruptedRecoverySupported: true,
    });
    await writeJson(join(sessionDir, "completion.json"), completion(case1));
    await mkdir(join(sessionDir, "round-2"));
    await writeJson(join(sessionDir, "round-2", "completion.json"), completion(case2));

    const doc = await buildLinkage(sessionId, root, output);
    expect(doc.defectLinks).toHaveLength(1);
    expect(doc.defectLinks[0]!.ruleIds).toEqual(["chest.reward.once"]);
    expect(doc.defectLinks[0]!.scenario).toBe("duplicate-reward");
    expect(doc.caseLinks).toHaveLength(2);
    // case 目录不存在，verified 全部 false，不伪造通过。
    expect(doc.caseLinks.every(link => link.verified === false)).toBe(true);
  });

  test("⑥ 幂等：同输入两次生成内容一致，sha256 一致", async () => {
    const { output, sessionId } = await makeSession();
    const a = await buildLinkage(sessionId, root, output);
    const b = await buildLinkage(sessionId, root, output);
    expect(stringifyLinkage(a)).toBe(stringifyLinkage(b));
    expect(linkageSha256(a)).toBe(linkageSha256(b));
    // 写两次也是幂等重写同一路径。
    await writeLinkage(a, output);
    const first = await readFile(join(output, sessionId, "linkage.json"), "utf8");
    await writeLinkage(b, output);
    const second = await readFile(join(output, sessionId, "linkage.json"), "utf8");
    expect(first).toBe(second);
    expect(await readFile(join(output, sessionId, "linkage.sha256"), "utf8")).toBe(linkageSha256(a));
  });

  test("⑦ 旧会话（无 cursor / 无 attempt 目录）也能只读生成", async () => {
    const { output, sessionId } = await makeSession();
    // 模拟历史遗留布局：删除 cursor.json 与任何 attempt-N/（若存在）。
    await rm(join(output, sessionId, "cursor.json"), { force: true });
    for (const entry of ["attempt-1", "attempt-2"]) {
      await rm(join(output, sessionId, entry), { recursive: true, force: true });
    }
    const doc = await buildLinkage(sessionId, root, output);
    expect(doc.caseLinks).toHaveLength(1);
    expect(doc.caseLinks[0]!.verified).toBe(true);
    expect(doc.gridReplay).not.toBeNull();
    expect(doc.webglReplay).toBeNull();
  });
});
