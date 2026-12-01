import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { SessionService } from "../packages/runner/src/session-service.ts";
import { createControlApi } from "../packages/runner/src/control-api.ts";
import { cleanRuns } from "../packages/runner/src/clean.ts";
import {
  COMMITTED_FILE, CURSOR_FILE, SUBMITTED_FILE,
  appendSessionLine, atomicWriteJson, parseSessionJsonl, readCursor, readJsonBounded,
  type SessionCursor,
} from "../packages/runner/src/session-persistence.ts";

const root = process.cwd();
// 恢复夹具固定单轮（strategyRecovery:false）：runCampaign 的多轮是各自独立的 episode，
// actionId 每轮都从 action-1 重新编号，跨轮无法用 actionId 作为唯一 receipts 键。
// 恢复边界（按范围声明，不夸大）：
//  - 单轮 / 轮1 中断：可精确续跑（新 attempt、同一 sessionId、未确认不执行、预算不重置）；
//  - 轮2 已提交步骤后崩溃：根 committed 只含轮1步骤而 cursor.round>1 → RESUME_STATE_CONFLICT；
//  - 轮2 提交前崩溃（cursor.round 仍为 1）：走 attempt 续跑，且新流水隔离在 attempt-N/ 内，
//    绝不 append 进 attempt-1 的根 committed.jsonl。
// 主路径测试用单轮夹具确保 actionId 唯一；跨轮边界用专门用例验证。
const baseRequest = {
  gameId: "grid-fixture" as const,
  targetKind: "test-fixture" as const,
  provider: "baseline" as const,
  scenario: "normal" as const,
  strategyRecovery: false as const,
  maxActions: 4,
  maxModelCalls: 4,
  maxMs: 5000,
};
const outputRoot = () => mkdtemp(join(tmpdir(), "playraanger-resume-"));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** 先完整跑一次，再人为制造「硬杀后未终态」的磁盘现场。 */
async function makeInterrupted(output: string, keepSteps = 2): Promise<string> {
  const service = new SessionService(root, output);
  const started = await service.start(baseRequest);
  await service.wait(started.id);
  await service.close();
  const directory = join(output, started.id);
  const committed = await parseSessionJsonl(join(directory, COMMITTED_FILE));
  if (committed.rows.length <= keepSteps) throw new Error("NOT_ENOUGH_STEPS");
  const kept = committed.rows.slice(0, keepSteps);
  const keptLast = kept.at(-1)!;
  const keptActionId = String((keptLast.data as { action: { actionId: string } }).action.actionId);
  await writeFile(join(directory, COMMITTED_FILE),
    `${kept.map(row => JSON.stringify({ ...row.data, ...row.meta })).join("\n")}\n`);
  const cursor = await readCursor(directory);
  if (!cursor) throw new Error("CURSOR_MISSING");
  const patched: SessionCursor = {
    ...cursor,
    lastActionId: keptActionId,
    lastStateId: `${(keptLast.data as { after: { episodeId: string; tick: number } }).after.episodeId}:${(keptLast.data as { after: { tick: number } }).after.tick}`,
    actions: keepSteps,
    status: "running",
  };
  await atomicWriteJson(join(directory, CURSOR_FILE), patched);
  await rm(join(directory, "session.json"), { force: true });
  await rm(join(directory, "completion.json"), { force: true });
  await rm(join(directory, "completion.sha256"), { force: true });
  await rm(join(directory, "campaign.json"), { force: true });
  return started.id;
}

describe("会话重启恢复与历史查询", () => {
  test("新会话落 cursor 与带哈希链的审计行，completion 声明支持恢复", async () => {
    const output = await outputRoot();
    const service = new SessionService(root, output);
    const started = await service.start(baseRequest);
    const done = await service.wait(started.id);
    await service.close();
    const cursor = await readCursor(join(output, started.id));
    expect(cursor?.status).toBe("completed");
    expect(cursor?.actions).toBe(4);
    expect(cursor?.attemptId).toBe(1);
    const submitted = await parseSessionJsonl(join(output, started.id, SUBMITTED_FILE));
    expect(submitted.rows).toHaveLength(4);
    expect(submitted.hasLegacy).toBe(false);
    expect(submitted.rows[0]?.meta?.sha256).toMatch(/^[a-f0-9]{64}$/);
    const committed = await parseSessionJsonl(join(output, started.id, COMMITTED_FILE));
    expect(committed.rows).toHaveLength(4);
    expect(committed.chainBroken).toBe(false);
    const completion = await readJsonBounded<{ interruptedRecoverySupported: boolean }>(
      join(output, started.id, "completion.json"), 262_144);
    expect(completion.interruptedRecoverySupported).toBe(true);
    expect(done.attempts).toBe(1);
    expect(done.startedAt).not.toBeNull();
    expect(done.durable).toBe(true);
  });

  test("中断后新 attempt 续跑：预算不重置、未确认动作不执行、写入 attempt-2", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const directory = join(output, id);
    await appendSessionLine(join(directory, SUBMITTED_FILE), {
      command: "wait", targetId: null, durationTicks: 1,
      actionId: "action-unconfirmed", expectedStateId: "never:0",
    }, { sessionId: id, round: 1, attemptId: 1 });
    const service = new SessionService(root, output);
    const resumed = await service.resume(id);
    expect(resumed.attempts).toBe(2);
    expect(resumed.lastResumedAt).not.toBeNull();
    expect(resumed.actions).toBe(2);
    expect(resumed.events.some(event => event.type === "resume")).toBe(true);
    const done = await service.wait(id);
    await service.close();
    expect(done.actions).toBe(4);
    expect(done.state).not.toBe("failed");
    const committed = await parseSessionJsonl(join(directory, COMMITTED_FILE));
    expect(committed.rows.some(row => String(row.data.actionId) === "action-unconfirmed")).toBe(false);
    const cursor = await readCursor(directory);
    expect(cursor?.status).toBe("completed");
    expect(cursor?.attemptId).toBe(2);
    expect(cursor?.actions).toBe(4);
    expect((await stat(join(directory, "attempt-2", "completion.json"))).isFile()).toBe(true);
  });

  test("resume 不污染轮1根流水：根 committed 行数与字节不变，新步骤只落 attempt-2/", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const directory = join(output, id);
    const rootCommitted = join(directory, COMMITTED_FILE);
    const rootSubmitted = join(directory, SUBMITTED_FILE);
    const beforeCommitted = await readFile(rootCommitted, "utf8");
    const beforeSubmitted = await readFile(rootSubmitted, "utf8");
    const service = new SessionService(root, output);
    await service.resume(id);
    const done = await service.wait(id);
    await service.close();
    expect(done.state).not.toBe("failed");
    // 根审计流水一字节都不增长：attempt-2 的步骤绝不 append 进 attempt-1 的证据。
    expect(await readFile(rootCommitted, "utf8")).toBe(beforeCommitted);
    expect(await readFile(rootSubmitted, "utf8")).toBe(beforeSubmitted);
    // 新步骤全部落在 attempt-2/round-1/ 独立目录，哈希链完整。
    const resumed = await parseSessionJsonl(join(directory, "attempt-2", "round-1", COMMITTED_FILE));
    expect(resumed.rows).toHaveLength(2);
    expect(resumed.chainBroken).toBe(false);
    expect(resumed.rows.every(row => row.meta?.attemptId === 2 && row.meta?.round === 1)).toBe(true);
  });

  test("cursor.round 与已提交轮次不符时拒绝恢复，不产生跳号 round 目录", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const directory = join(output, id);
    // 伪造 cursor.round=2，但根 committed 全是轮1步骤（episode-01）——跨轮冲突。
    const cursor = await readCursor(directory);
    if (!cursor) throw new Error("CURSOR_MISSING");
    await atomicWriteJson(join(directory, CURSOR_FILE), { ...cursor, round: 2, status: "running" } satisfies SessionCursor);
    const service = new SessionService(root, output);
    await expect(service.resume(id)).rejects.toThrow("RESUME_STATE_CONFLICT");
    await service.close();
    const attemptDirs = (await readdir(directory)).filter(name => name.startsWith("attempt-"));
    expect(attemptDirs).toEqual([]);
    // 根目录里没有跳号的 round-3/round-4 之类。
    const roundDirs = (await readdir(directory)).filter(name => /^round-\d+$/.test(name));
    expect(roundDirs).toEqual([]);
  });

  test("capabilities 按范围声明恢复能力，不承诺多轮精确续跑", async () => {
    const service = new SessionService(root, await outputRoot());
    const caps = service.capabilities();
    expect(caps.sessionResume).toEqual({ singleRound: true, multiRound: "conflict-rejected" });
    await service.close();
  });

  test("buildHash 不符拒绝恢复，返回 RESUME_STATE_CONFLICT", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const service = new SessionService(root, output);
    const info = await readJsonBounded<Record<string, unknown>>(
      join(output, id, "build_info.json"), 262_144);
    info.buildHash = "0".repeat(64);
    await writeFile(join(output, id, "build_info.json"), JSON.stringify(info, null, 2));
    await expect(service.resume(id)).rejects.toThrow("RESUME_STATE_CONFLICT");
    await service.close();
  });

  test("已完成的会话拒绝恢复，且不会被改写", async () => {
    const output = await outputRoot();
    const service = new SessionService(root, output);
    const started = await service.start(baseRequest);
    await service.wait(started.id);
    const before = await readFile(join(output, started.id, "session.json"), "utf8");
    await expect(service.resume(started.id)).rejects.toThrow("SESSION_NOT_RESUMABLE");
    expect(await readFile(join(output, started.id, "session.json"), "utf8")).toBe(before);
    await service.close();
  });

  test("历史查询只读推导旧数据：durable=false、字段来源标记、不伪造 SessionView", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const service = new SessionService(root, output);
    const history = await service.listHistory({ limit: 10 });
    expect(history.total).toBe(1);
    const item = history.entries[0]!;
    expect(item.id).toBe(id);
    expect(item.durable).toBe(false);
    expect(item.interrupted).toBe(true);
    expect(item.state).not.toBeNull();
    expect(item.fields.derived).toContain("state");
    expect(item.sourcePath).toBe(id);
    expect(item.sourcePath).not.toContain(output);
    expect("events" in item).toBe(false);
    await expect(service.getHistoryEntry(id)).resolves.toMatchObject({ id, durable: false });
    await service.close();
  });

  test("历史查询跳过符号链接目录，不跟随、不列入", async () => {
    const output = await outputRoot();
    const outside = await mkdtemp(join(tmpdir(), "playraanger-resume-outside-"));
    const name = `session-${randomUUID()}`;
    await symlink(outside, join(output, name), process.platform === "win32" ? "junction" : "dir");
    const service = new SessionService(root, output);
    const history = await service.listHistory({ limit: 10 });
    expect(history.total).toBe(0);
    await expect(service.getHistoryEntry(name)).rejects.toThrow("SESSION_NOT_FOUND");
    await service.close();
  });

  test("clean 默认豁免 session 目录，--include-sessions 才清理", async () => {
    const baseRoot = await mkdtemp(join(tmpdir(), "playraanger-clean-session-"));
    const name = `session-${randomUUID()}`;
    const sessionDir = join(baseRoot, "runs", name);
    const caseDir = join(baseRoot, "runs", "case-old");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(sessionDir, { recursive: true });
    await mkdir(caseDir, { recursive: true });
    const old = new Date(Date.now() - 20 * 86_400_000);
    await utimes(sessionDir, old, old);
    await utimes(caseDir, old, old);
    const first = await cleanRuns(baseRoot, { days: 7, keep: 0, yes: true });
    expect(first.deleted).toEqual(["case-old"]);
    expect((await stat(sessionDir)).isDirectory()).toBe(true);
    const second = await cleanRuns(baseRoot, { days: 7, keep: 0, yes: true, includeSessions: true });
    expect(second.deleted).toEqual([name]);
    await expect(stat(sessionDir)).rejects.toThrow();
  });

  test("控制 API 暴露历史摘要与 409 冲突码，拒绝跨站 resume", async () => {
    const output = await outputRoot();
    const id = await makeInterrupted(output, 2);
    const service = new SessionService(root, output, () => ({
      provider: { mode: "baseline", model: "rule-explorer-v1 (not AI)" },
      plan: async observation => ({
        action: observation.legalActions[0]!, reason: "test", evidenceStateId: observation.stateId,
      }),
    }));
    void service;
    const controls = createControlApi(root, output);
    const server = createServer((req, res) => { void controls.handler(req, res); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("BIND_FAILED");
    const url = `http://127.0.0.1:${address.port}`;
    try {
      const history = await fetch(`${url}/history/sessions?limit=10&includeInterrupted=true`);
      expect(history.status).toBe(200);
      const body = await history.json() as { entries: { id: string; durable: boolean }[] };
      expect(body.entries.some(item => item.id === id && item.durable === false)).toBe(true);
      const detail = await fetch(`${url}/sessions/${id}`);
      expect(detail.status).toBe(200);
      expect((await detail.json() as { durable: boolean }).durable).toBe(false);
      const blocked = await fetch(`${url}/sessions/${id}/resume`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: "{}",
      });
      expect(blocked.status).toBe(403);
      const info = await readJsonBounded<Record<string, unknown>>(
        join(output, id, "build_info.json"), 262_144);
      info.buildHash = "1".repeat(64);
      await writeFile(join(output, id, "build_info.json"), JSON.stringify(info, null, 2));
      const conflict = await fetch(`${url}/sessions/${id}/resume`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: url }, body: "{}",
      });
      expect(conflict.status).toBe(409);
      expect((await conflict.json() as { error: string }).error).toBe("RESUME_STATE_CONFLICT");
    } finally {
      await controls.service.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
