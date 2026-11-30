import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { EpisodeResult, Snapshot, StepRecord, Action, BuildInfo } from "../../protocol/src/index.ts";
import { sha256, writeArtifact } from "./artifact.ts";
import { replay } from "./replay.ts";
import { appendSessionLine, COMMITTED_FILE, SUBMITTED_FILE } from "./session-persistence.ts";

export interface SessionRecorderMeta {
  sessionId: string;
  round: number;
  attemptId: number;
  /** 新 attempt 的 completion 写到独立目录，不覆盖 attempt-1 的证据。 */
  completionDirectory?: string;
}

export class SessionRecorder {
  private constructor(
    readonly directory: string,
    private readonly meta: SessionRecorderMeta,
  ) {}
  static async create(
    directory: string, initial: Snapshot, buildInfo: BuildInfo, meta?: Partial<SessionRecorderMeta>,
  ): Promise<SessionRecorder> {
    await mkdir(directory, { recursive: false });
    await writeFile(join(directory, "initial_state.json"), JSON.stringify(initial, null, 2), { flag: "wx" });
    await writeFile(join(directory, "build_info.json"), JSON.stringify(buildInfo, null, 2), { flag: "wx" });
    const resolved: SessionRecorderMeta = {
      sessionId: meta?.sessionId ?? basename(directory),
      round: meta?.round ?? 1,
      attemptId: meta?.attemptId ?? 1,
      completionDirectory: meta?.completionDirectory,
    };
    return new SessionRecorder(directory, resolved);
  }
  /** 恢复已有 session 目录：保留原 initial/build_info，只续写审计流水与新 attempt 证据。 */
  static async resume(directory: string, meta: SessionRecorderMeta): Promise<SessionRecorder> {
    return new SessionRecorder(directory, {
      ...meta,
      completionDirectory: meta.completionDirectory ?? join(directory, `attempt-${meta.attemptId}`),
    });
  }
  async submitted(action: Action): Promise<void> {
    const { sessionId, round, attemptId } = this.meta;
    await appendSessionLine(join(this.directory, SUBMITTED_FILE), { ...action }, { sessionId, round, attemptId });
  }
  async committed(step: StepRecord): Promise<void> {
    const { sessionId, round, attemptId } = this.meta;
    await appendSessionLine(join(this.directory, COMMITTED_FILE), { ...step }, { sessionId, round, attemptId });
  }
  async finish(result: EpisodeResult, caseDirectory: string, buildInfo: BuildInfo): Promise<void> {
    await writeArtifact(caseDirectory, result, buildInfo.buildHash, buildInfo);
    const verification = replay(result);
    const content = JSON.stringify({
      outcome: result.status, caseId: caseDirectory.split(/[\\/]/).at(-1),
      steps: result.steps.length, provider: result.provider,
      replay: { completed: verification.completed, reproduced: verification.reproduced, divergenceIndex: verification.divergenceIndex },
      defect: result.status === "DEFECT_CONFIRMED" ? {
        kind: "disclosed-fixture-defect",
        ruleIds: [...new Set(result.steps.flatMap(step => step.assertions).filter(check => !check.passed).map(check => check.ruleId))],
      } : null,
      automaticRepair: false,
      // 新会话/新 attempt 的 completion 声明支持中断恢复；旧产物保持原值，不回写。
      interruptedRecoverySupported: true,
      attemptId: this.meta.attemptId,
    }, null, 2);
    const target = this.meta.completionDirectory ?? this.directory;
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "completion.json"), content, { flag: "wx" });
    await writeFile(join(target, "completion.sha256"), sha256(content), { flag: "wx" });
  }
}
