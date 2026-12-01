import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  SessionIdSchema, StartSessionSchema,
  type SessionSummary, type SessionView, type StartSession,
} from "../../protocol/src/control.ts";
import {
  SnapshotSchema, canonical,
  type BuildInfo, type Snapshot, type StepRecord,
} from "../../protocol/src/index.ts";
import { GameSession } from "../../sdk-web/src/index.ts";
import { gameRules } from "./games.ts";
import { runCampaign } from "./episode.ts";
import { BaselinePlanner, type Planner } from "./policy.ts";
import { LocalModelClient, modelOptionsFromEnv, safeModelError, type ModelOptions } from "./model-client.ts";
import { collectBuildInfo } from "./build-info.ts";
import { modelBuildHash } from "./artifact.ts";
import { SessionRecorder } from "./recorder.ts";
import { listEngineAdapters } from "./engine-adapter.ts";
import {
  COMMITTED_FILE, CURSOR_FILE, REQUEST_FILE, SUBMITTED_FILE,
  appendSessionLine, atomicWriteJson, parseSessionJsonl, readCursor,
  readJsonBounded, readRequestRecord, sha256Text,
  type SessionCursor, type SessionRequestRecord,
} from "./session-persistence.ts";

interface LiveSession {
  view: SessionView;
  controller: AbortController;
  completion: Promise<void>;
  startedAt: string;
  attemptId: number;
  baseRound: number;
  lastActionId: string | null;
  lastStateId: string | null;
  baseModelCalls: number;
  resumeSnapshot?: Snapshot;
}

export interface SessionHistoryQuery {
  limit?: number;
  state?: string;
  gameId?: string;
  includeInterrupted?: boolean;
}

export interface SessionHistoryResult {
  total: number;
  entries: SessionSummary[];
}

const SESSION_DIR = /^session-[a-f0-9-]{36}$/;

export class SessionService {
  private sessions = new Map<string, LiveSession>();
  private starting = false;
  constructor(
    private readonly root: string, private readonly outputRoot: string,
    private readonly modelFactory?: (options: ModelOptions) => Planner,
  ) {}

  capabilities() {
    return {
      tool: "PlayRaanger", targetKinds: ["test-fixture"], externalGameControl: false,
      textConfigured: Boolean(process.env.PLAYRANGER_MODEL_URL && process.env.PLAYRANGER_MODEL),
      visionConfigured: Boolean(process.env.PLAYRANGER_VISION_MODEL_URL && process.env.PLAYRANGER_VISION_MODEL),
      mockFallback: false, realModelVerified: false, sourceEditing: false,
      // 适配层机制验证骨架：注册表默认空；skeleton 只报 skeleton，不计入 available。
      // 注册声明 ≠ 引擎已接入；第二游戏品类仍未实现。
      engineAdapters: listEngineAdapters().map(item => ({
        id: item.id, engine: item.engine, status: item.status,
      })),
      secondGameCategory: "not-implemented",
      // 恢复能力按范围声明：单轮/轮1 中断可精确续跑；多轮中断不承诺精确续跑，一律拒绝。
      sessionResume: { singleRound: true, multiRound: "conflict-rejected" },
    };
  }

  list(): SessionView[] { return [...this.sessions.values()].map(item => structuredClone(item.view)).reverse(); }
  has(raw: string): boolean { return this.sessions.has(raw); }
  get(raw: string): SessionView {
    const id = SessionIdSchema.parse(raw);
    const item = this.sessions.get(id);
    if (!item) throw new Error("SESSION_NOT_FOUND");
    return structuredClone(item.view);
  }

  private dir(id: string): string { return join(this.outputRoot, id); }

  private async writeCursor(live: LiveSession, status: SessionCursor["status"]): Promise<void> {
    const cursor: SessionCursor = {
      sessionId: live.view.id,
      lastActionId: live.lastActionId,
      lastStateId: live.lastStateId,
      actions: live.view.actions,
      modelCalls: live.view.modelCalls,
      recoveries: live.view.recoveries,
      startedAt: live.startedAt,
      elapsedMs: Math.max(0, Date.now() - Date.parse(live.startedAt)),
      round: Math.max(1, live.view.rounds),
      attemptId: live.attemptId,
      status,
    };
    await atomicWriteJson(join(this.dir(live.view.id), CURSOR_FILE), cursor);
  }

  private async writeSessionView(live: LiveSession): Promise<void> {
    // session.json 已落盘，view 的 durable 语义与磁盘摘要保持一致。
    live.view.durable = true;
    const target = join(this.dir(live.view.id), "session.json");
    const content = JSON.stringify(live.view, null, 2);
    try {
      await writeFile(target, content, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      const attemptDirectory = join(this.dir(live.view.id), `attempt-${live.attemptId}`);
      await mkdir(attemptDirectory, { recursive: true });
      await writeFile(join(attemptDirectory, "session.json"), content, { flag: "wx" });
    }
  }

  private event(live: LiveSession, type: SessionView["events"][number]["type"], detail: string) {
    const previous = live.view.events.at(-1)?.sequence ?? 0;
    live.view.events.push({ sequence: previous + 1, type, at: new Date().toISOString(), detail });
    if (live.view.events.length > 500) live.view.events.shift();
  }

  async start(raw: unknown): Promise<SessionView> {
    const request = StartSessionSchema.parse(raw);
    if (this.starting || [...this.sessions.values()].some(item => item.view.state === "running")) throw new Error("SESSION_BUSY");
    if (this.sessions.size >= 30) throw new Error("SESSION_HISTORY_LIMIT");
    this.starting = true;
    try {
      const controller = new AbortController();
      const id = `session-${randomUUID()}`;
      const directory = this.dir(id);
      const auditFile = join(directory, "model-calls.jsonl");
      let live: LiveSession;
      const options: ModelOptions | undefined = request.provider === "model" ? {
        ...modelOptionsFromEnv(), signal: controller.signal,
        onAudit: async event => {
          await appendFile(auditFile, `${JSON.stringify({ ...event, attemptId: 1 })}\n`);
          if (live) {
            live.view.modelCalls++;
            this.event(live, "model-call", `${event.status} / ${event.elapsedMs}ms / ${event.errorCode ?? "ok"}`);
            await this.writeCursor(live, "running");
          }
        },
      } : undefined;
      // 配置或模型地址策略错误在启动前失败，不暗中回退 baseline。
      const planner = options ? (this.modelFactory?.(options) ?? new LocalModelClient(options)) : new BaselinePlanner();
      const rules = gameRules(request.gameId);
      const session = new GameSession(rules.createInitialState(request.scenario), undefined, rules);
      const buildInfo = await collectBuildInfo(this.root, { gameId: rules.id, input: "scripted" });
      await mkdir(this.outputRoot, { recursive: true });
      const recorder = await SessionRecorder.create(directory, session.checkpoint(), buildInfo, {
        sessionId: id, round: 1, attemptId: 1,
      });
      const startedAt = new Date().toISOString();
      const view: SessionView = {
        id, gameId: request.gameId, targetKind: "test-fixture", requestedProvider: request.provider,
        state: "running", outcome: null, actions: 0, violations: 0, modelCalls: 0,
        caseId: null, caseIds: [], rounds: 1, recoveries: 0, errorCode: null, events: [],
        attempts: 1, startedAt, lastResumedAt: null, durable: false,
      };
      live = {
        view, controller, completion: Promise.resolve(), startedAt, attemptId: 1, baseRound: 0,
        lastActionId: null, lastStateId: session.observe().stateId, baseModelCalls: 0,
      };
      this.sessions.set(id, live);
      await atomicWriteJson(join(directory, REQUEST_FILE), {
        request: { ...request, strategyRecovery: request.strategyRecovery ?? true },
        provider: planner.provider,
      } satisfies SessionRequestRecord);
      await this.writeCursor(live, "running");
      this.event(live, "started", `${request.gameId} / ${planner.provider.mode} / ${planner.provider.model}`);
      live.completion = this.execute(live, session, planner, request, recorder, buildInfo);
      return structuredClone(live.view);
    } finally { this.starting = false; }
  }

  /**
   * 新 attempt、同一 sessionId：只恢复已提交步骤，未确认动作不执行；预算按原 startedAt 续算。
   */
  async resume(rawId: string, patch?: Partial<StartSession>): Promise<SessionView> {
    const id = SessionIdSchema.parse(rawId);
    const inMemory = this.sessions.get(id);
    if (inMemory) {
      // 仍在跑：忙碌；已到终态：只读、不可续跑。二者不可混为一谈。
      if (inMemory.view.state === "running") throw new Error("SESSION_BUSY");
      throw new Error("SESSION_NOT_RESUMABLE");
    }
    const directory = this.dir(id);
    const cursor = await readCursor(directory);
    if (!cursor || cursor.status !== "running") throw new Error("SESSION_NOT_RESUMABLE");
    const record = await readRequestRecord(directory);
    if (!record) throw new Error("SESSION_NOT_RESUMABLE");
    const merged = StartSessionSchema.parse({ ...record.request, ...(patch ?? {}) });
    if (merged.gameId !== record.request.gameId || merged.scenario !== record.request.scenario
      || merged.provider !== record.request.provider || merged.maxActions > record.request.maxActions
      || merged.maxModelCalls > record.request.maxModelCalls || merged.maxMs > record.request.maxMs) {
      throw new Error("RESUME_STATE_CONFLICT");
    }
    const buildInfo = await readJsonBounded<BuildInfo>(join(directory, "build_info.json"), 262_144);
    if (buildInfo.buildHash !== await modelBuildHash(this.root)) throw new Error("RESUME_STATE_CONFLICT");
    const rawInitial = await readJsonBounded<unknown>(join(directory, "initial_state.json"), 262_144);
    let initial: Snapshot;
    try { initial = SnapshotSchema.parse(rawInitial); }
    catch { throw new Error("RESUME_STATE_CONFLICT"); }
    const committed = await parseSessionJsonl<StepRecord>(join(directory, COMMITTED_FILE));
    const submitted = await parseSessionJsonl(join(directory, SUBMITTED_FILE));
    if (committed.hasLegacy || submitted.hasLegacy || committed.chainBroken || submitted.chainBroken) {
      throw new Error("RESUME_STATE_CONFLICT");
    }
    const committedIds = new Set(committed.rows.map(row => String((row.data as StepRecord).action.actionId)));
    const unconfirmed = submitted.rows.filter(row => !committedIds.has(String(row.data.actionId)));
    // 未确认行只记录事件，绝不进入 receipts，也不直接执行。
    if (committed.rows.length > 0) {
      for (let index = 0; index < committed.rows.length; index++) {
        const step = committed.rows[index]!.data;
        if (index > 0) {
          const previous = committed.rows[index - 1]!.data;
          if (!canonical(previous.after) || canonical(previous.after) !== canonical(step.before)) {
            throw new Error("RESUME_STATE_CONFLICT");
          }
        }
      }
    }
    const last = committed.rows.at(-1)?.data;
    const snapshot: Snapshot = {
      ...initial,
      state: last ? structuredClone(last.after) : structuredClone(initial.state),
      receipts: committed.rows.map(row => {
        const step = row.data;
        return { actionId: step.action.actionId, action: step.action, transition: step.transition };
      }),
    };
    if (snapshot.receipts.some(item => item.actionId !== item.action.actionId)) throw new Error("RESUME_STATE_CONFLICT");
    const rules = gameRules(merged.gameId);
    const session = new GameSession(snapshot.state, undefined, rules);
    session.restore(snapshot);
    if (session.observe().stateId !== cursor.lastStateId) throw new Error("RESUME_STATE_CONFLICT");
    // cursor.round 必须与根 committed 里已提交步骤的 episode 属于同一轮。
    // 真实多轮中断时：根 committed 只含轮1步骤（轮N 在 round-N/ 子目录），
    // 若 cursor.round>1 即说明轮2已提交，跨轮无法用 actionId 去重，一律拒绝而非跳号续跑。
    const expectedEpisodeId = cursor.round <= 1
      ? initial.state.episodeId
      : `${initial.state.episodeId}-round-${cursor.round}`;
    const actualEpisodeId = last?.after.episodeId ?? initial.state.episodeId;
    if (actualEpisodeId !== expectedEpisodeId) throw new Error("RESUME_STATE_CONFLICT");

    const controller = new AbortController();
    const attemptId = cursor.attemptId + 1;
    const remainingActions = merged.maxActions - cursor.actions;
    const remainingCalls = merged.maxModelCalls - cursor.modelCalls;
    const remainingMs = merged.maxMs - (Date.now() - Date.parse(cursor.startedAt));
    if (remainingActions <= 0 || remainingCalls <= 0 || remainingMs <= 0) throw new Error("RESUME_BUDGET_EXHAUSTED");
    const auditFile = join(directory, "model-calls.jsonl");
    let live: LiveSession;
    const options: ModelOptions | undefined = merged.provider === "model" ? {
      ...modelOptionsFromEnv(), signal: controller.signal,
      onAudit: async event => {
        await appendSessionLine(auditFile, { ...event }, {
          sessionId: id, round: Math.max(1, cursor.round), attemptId,
        });
        if (live) {
          live.view.modelCalls++;
          this.event(live, "model-call", `attempt-${attemptId} / ${event.status} / ${event.errorCode ?? "ok"}`);
          await this.writeCursor(live, "running");
        }
      },
    } : undefined;
    if (record.provider.mode === "local-model" || record.provider.mode === "remote-model") {
      if (!options || modelOptionsFromEnv().model !== record.provider.model) throw new Error("RESUME_STATE_CONFLICT");
    }
    const planner = options ? (this.modelFactory?.(options) ?? new LocalModelClient(options)) : new BaselinePlanner();
    if (planner.provider.model !== record.provider.model || planner.provider.mode !== record.provider.mode) {
      throw new Error("RESUME_STATE_CONFLICT");
    }
    // resume 的 index=0 审计流水必须写进 attempt-N/round-1/ 独立目录，
    // 绝不 append 进 attempt-1 的根 committed.jsonl（旧证据不可被污染）。
    const firstRoundDirectory = join(directory, `attempt-${attemptId}`, "round-1");
    await mkdir(firstRoundDirectory, { recursive: true });
    const recorder = await SessionRecorder.resume(firstRoundDirectory, {
      sessionId: id, round: 1, attemptId,
      // completion（attempt 级完成证据）仍写 attempt-N/，满足既有证据布局与测试。
      completionDirectory: join(directory, `attempt-${attemptId}`),
    });
    const view: SessionView = {
      id, gameId: merged.gameId, targetKind: "test-fixture", requestedProvider: merged.provider,
      state: "running", outcome: null, actions: cursor.actions, violations: 0, modelCalls: cursor.modelCalls,
      caseId: cursor.lastActionId ? null : null, caseIds: [], rounds: cursor.round,
      recoveries: cursor.recoveries, errorCode: null, events: [], attempts: attemptId,
      startedAt: cursor.startedAt, lastResumedAt: new Date().toISOString(), durable: false,
    };
    live = {
      view, controller, completion: Promise.resolve(), startedAt: cursor.startedAt,
      attemptId, baseRound: cursor.round, lastActionId: cursor.lastActionId,
      lastStateId: cursor.lastStateId, baseModelCalls: cursor.modelCalls, resumeSnapshot: snapshot,
    };
    this.sessions.set(id, live);
    await this.writeCursor(live, "running");
    this.event(live, "resume",
      `attempt-${attemptId} / 未确认 ${unconfirmed.length} 条不执行 / 剩余 ${remainingActions} 动作 ${remainingCalls} 调用 ${remainingMs}ms`);
    const request: StartSession = { ...merged, maxActions: remainingActions, maxModelCalls: remainingCalls, maxMs: remainingMs };
    live.completion = this.execute(live, session, planner, request, recorder, buildInfo);
    return structuredClone(live.view);
  }

  private async execute(
    live: LiveSession, session: GameSession, planner: Planner, request: StartSession,
    recorder: SessionRecorder, buildInfo: BuildInfo,
  ) {
    const sessionDirectory = this.dir(live.view.id);
    const attemptDirectory = live.attemptId > 1 ? join(sessionDirectory, `attempt-${live.attemptId}`) : sessionDirectory;
    try {
      let roundRecorder = recorder;
      const campaign = await runCampaign(session.inspect(), planner, {
        maxActions: request.maxActions, maxModelCalls: request.maxModelCalls, maxMs: request.maxMs,
        signal: live.controller.signal, recovery: true, rules: session.rules,
        strategyRecovery: request.strategyRecovery,
        resumeSnapshot: live.resumeSnapshot,
        onRecovery: event => {
          live.view.recoveries++;
          this.event(live, "recovery", `${event.level} / ${event.change}`);
          void this.writeCursor(live, "running");
        },
        onEpisodeStart: async (roundSession, index) => {
          // 轮次在本次 attempt 内独立从 1 编号，与 cursor.round 解耦，杜绝 attempt-N 内跳号。
          const roundNumber = index + 1;
          if (index > 0) {
            // resume：后续轮写在 attempt-N/round-n/；start：维持根目录 round-N/ 原布局。
            // index=0 的 recorder 已由调用方备好（start=根目录 / resume=attempt-N/round-1/）。
            const roundDirectory = live.attemptId > 1
              ? join(attemptDirectory, `round-${roundNumber}`)
              : join(sessionDirectory, `round-${roundNumber}`);
            roundRecorder = await SessionRecorder.resume(roundDirectory, {
              sessionId: live.view.id, round: roundNumber, attemptId: live.attemptId,
              completionDirectory: roundDirectory,
            });
            await mkdir(roundDirectory, { recursive: true });
            await writeFile(join(roundDirectory, "initial_state.json"),
              JSON.stringify(roundSession.checkpoint(), null, 2), { flag: "wx" });
          }
          live.view.rounds = roundNumber;
          this.event(live, "round", `attempt-${live.attemptId} / round ${roundNumber} / independent initial state`);
        },
        onStrategyRecovery: event => {
          live.view.recoveries++;
          this.event(live, "recovery", `${event.level} / ${event.change}`);
          void this.writeCursor(live, "running");
        },
        onSubmit: async action => {
          await roundRecorder.submitted(action);
          this.event(live, "submitted", `${action.actionId}: ${action.command}`);
        },
        onStep: async step => {
          await roundRecorder.committed(step);
          live.lastActionId = step.action.actionId;
          live.lastStateId = session.rules.stateId(step.after);
          live.view.actions++;
          live.view.violations += step.assertions.filter(check => !check.passed).length;
          this.event(live, "step", `${step.action.command} / ${step.assertions.filter(check => !check.passed).length} violations`);
          await this.writeCursor(live, "running");
        },
        onEpisode: async result => {
          const caseId = `case-${randomUUID()}`;
          await roundRecorder.finish(result, join(this.outputRoot, caseId), buildInfo);
          live.view.caseIds.push(caseId);
          live.view.caseId = caseId;
        },
      });
      const result = campaign.episodes.at(-1)!;
      await mkdir(attemptDirectory, { recursive: true });
      await writeFile(join(attemptDirectory, "campaign.json"), JSON.stringify({
        caseIds: live.view.caseIds, strategyEvents: campaign.strategyEvents,
        rounds: campaign.episodes.length, sourceEditing: false, attemptId: live.attemptId,
      }, null, 2), { flag: "wx" });
      live.view.modelCalls = live.baseModelCalls
        + campaign.episodes.reduce((sum, episode) => sum + episode.modelCalls, 0);
      live.view.outcome = result.status;
      live.view.errorCode = result.error;
      live.view.state = live.controller.signal.aborted ? "cancelled" : result.status === "ENVIRONMENT_FAILURE" ? "failed" : "completed";
      this.event(live, "finished", `attempt-${live.attemptId} / ${result.status} / case persisted`);
    } catch (error) {
      live.view.state = "failed";
      live.view.errorCode = safeModelError(error);
      this.event(live, "error", live.view.errorCode);
    } finally {
      await this.writeCursor(live, live.view.state === "running" ? "failed" : live.view.state).catch(() => {
        live.view.state = "failed";
        live.view.errorCode = "SESSION_PERSISTENCE_FAILED";
      });
      try {
        await this.writeSessionView(live);
      } catch {
        live.view.state = "failed";
        live.view.errorCode = "SESSION_PERSISTENCE_FAILED";
      }
    }
  }

  cancel(id: string): SessionView {
    this.get(id);
    const live = this.sessions.get(id)!;
    if (live.view.state === "running") {
      live.controller.abort();
      live.view.state = "cancelled";
      void this.writeCursor(live, "cancelled");
    }
    return structuredClone(live.view);
  }

  async wait(id: string): Promise<SessionView> {
    this.get(id);
    await this.sessions.get(id)!.completion;
    return this.get(id);
  }

  /** 磁盘只读摘要：读不到身份写 null，不回填、不伪造成 SessionView。 */
  private async summarize(id: string): Promise<SessionSummary | null> {
    const directory = this.dir(id);
    let info;
    try { info = await lstat(directory); } catch { return null; }
    if (info.isSymbolicLink() || !info.isDirectory()) return null;
    const stored = new Set<string>();
    const derived = new Set<string>();
    const sessionRaw = await readFile(join(directory, "session.json"), "utf8").catch(() => null);
    const durable = sessionRaw !== null;
    const session = durable ? JSON.parse(sessionRaw) as Record<string, unknown> : null;
    const cursor = await readCursor(directory);
    const requestRecord = await readRequestRecord(directory);
    const submitted = await parseSessionJsonl(join(directory, SUBMITTED_FILE));
    const committed = await parseSessionJsonl(join(directory, COMMITTED_FILE));
    const completionRaw = await readFile(join(directory, "completion.json"), "utf8").catch(() => null);
    const shaSource = durable ? sessionRaw : await readFile(join(directory, CURSOR_FILE), "utf8").catch(() => null);
    const strOrNull = (value: unknown): string | null => typeof value === "string" && value ? value : null;
    const numOrNull = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
    if (session) {
      for (const key of ["id", "gameId", "requestedProvider", "state", "outcome", "errorCode",
        "actions", "violations", "modelCalls", "rounds", "attempts"]) if (key in session) stored.add(key);
    }
    if (cursor) for (const key of Object.keys(cursor)) stored.add(key);
    if (requestRecord) for (const key of ["gameId", "requestedProvider"]) stored.add(key);
    if (!session) {
      derived.add("gameId"); derived.add("requestedProvider"); derived.add("state");
      derived.add("actions"); derived.add("modelCalls"); derived.add("rounds"); derived.add("attempts");
    }
    const state = strOrNull(session?.state) ?? cursor?.status ?? (completionRaw ? "completed" : "running");
    if (!session) derived.add("state");
    const terminal = state === "completed" || state === "cancelled" || state === "failed";
    return {
      id,
      gameId: strOrNull(session?.gameId) ?? strOrNull(requestRecord?.request.gameId) ?? null,
      requestedProvider: strOrNull(session?.requestedProvider) ?? strOrNull(requestRecord?.request.provider) ?? null,
      state,
      outcome: strOrNull(session?.outcome) ?? null,
      errorCode: strOrNull(session?.errorCode) ?? null,
      actions: numOrNull(session?.actions) ?? cursor?.actions ?? committed.rows.length ?? null,
      violations: numOrNull(session?.violations) ?? null,
      modelCalls: numOrNull(session?.modelCalls) ?? cursor?.modelCalls ?? null,
      rounds: numOrNull(session?.rounds) ?? cursor?.round ?? null,
      attempts: numOrNull(session?.attempts) ?? cursor?.attemptId ?? null,
      durable,
      interrupted: !durable || (!terminal && cursor?.status === "running"),
      sourcePath: relative(this.outputRoot, directory),
      sha256: shaSource === null ? null : sha256Text(shaSource),
      fields: { stored: [...stored].sort(), derived: [...derived].sort() },
    };
  }

  async getHistoryEntry(rawId: string): Promise<SessionSummary> {
    const id = SessionIdSchema.parse(rawId);
    const found = await this.summarize(id);
    if (!found) throw new Error("SESSION_NOT_FOUND");
    return found;
  }

  async listHistory(query: SessionHistoryQuery = {}): Promise<SessionHistoryResult> {
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("INVALID_LIMIT");
    let names: string[];
    try { names = await readdir(this.outputRoot); } catch { return { total: 0, entries: [] }; }
    const candidates: { id: string; mtimeMs: number }[] = [];
    for (const name of names) {
      if (!SESSION_DIR.test(name)) continue;
      try {
        const info = await lstat(join(this.outputRoot, name));
        if (info.isSymbolicLink() || !info.isDirectory()) continue;
        candidates.push({ id: name, mtimeMs: info.mtimeMs });
      } catch { continue; }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const entries: SessionSummary[] = [];
    let total = 0;
    for (const item of candidates) {
      const summary = await this.summarize(item.id);
      if (!summary) continue;
      if (query.state && summary.state !== query.state) continue;
      if (query.gameId && summary.gameId !== query.gameId) continue;
      if (query.includeInterrupted === false && summary.interrupted) continue;
      total++;
      if (entries.length < limit) entries.push(summary);
    }
    return { total, entries };
  }

  async close(): Promise<void> {
    for (const live of this.sessions.values()) if (live.view.state === "running") live.controller.abort();
    await Promise.all([...this.sessions.values()].map(live => live.completion));
    this.sessions.clear();
  }
}
