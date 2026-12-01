import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { VisualRunReport } from "../../protocol/src/visual-agent.ts";
import {
  VisualRunRequestSchema,
  type VisualRunRequest,
} from "../../protocol/src/control.ts";
import { LocalModelClient, modelOptionsFromEnv, safeModelError } from "./model-client.ts";
import type { StructuredProvider } from "./visual-agent/model-policy.ts";
import { createVerifiedEvidenceZip } from "./visual-agent/evidence-zip.ts";
import { getGameProfile, type GameId } from "./visual-agent/profile.ts";
import { targetUrlFromOrigin } from "./visual-agent/local-targets.ts";
import "./visual-agent/grid-lab-profile.ts";
import "./visual-agent/signal-sort-profile.ts";
import {
  runVisualEpisode,
  type RunVisualEpisodeOptions,
  type VisualProgressUpdate,
} from "./visual-agent/runtime.ts";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function runError(code: string): Error {
  const error = new Error(code);
  error.name = code;
  return error;
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(stat => stat.isFile(), () => false);
}

export type VisualRunState = "running" | "completed" | "cancelled" | "failed";

export interface VisualRunView {
  id: string;
  state: VisualRunState;
  request: VisualRunRequest;
  providerFallback: false;
  startedAt: string;
  endedAt: string | null;
  elapsedMs: number;
  phase: VisualProgressUpdate["phase"];
  status: VisualRunReport["status"] | null;
  reason: string | null;
  actions: number | null;
  attempts: number | null;
  illegalActions: number | null;
  modelCalls: number | null;
  latestFrame: { id: string; sha256: string; capturedAtMs: number; width: number; height: number } | null;
  reading: VisualProgressUpdate["reading"];
  plan: VisualProgressUpdate["plan"];
  authorizedAction: VisualProgressUpdate["authorizedAction"];
  oracleChecks: VisualProgressUpdate["oracleChecks"];
  reportAvailable: boolean;
  evidenceAvailable: boolean;
  errorCode: string | null;
}

interface LiveVisualRun {
  view: VisualRunView;
  controller: AbortController;
  completion: Promise<void>;
  directory: string;
  latest: { id: string; sha256: string; capturedAtMs: number; width: number; height: number; png: Uint8Array } | null;
  evidence: { path: string; sha256: string; files: number } | null;
  evidencePending: Promise<{ path: string; sha256: string; files: number }> | null;
  cancelRequested: boolean;
}

export interface VisualRunServiceOptions {
  outputRoot: string;
  episodeRunner?: (options: RunVisualEpisodeOptions) => Promise<VisualRunReport>;
  providerFactory?: () => StructuredProvider | undefined;
  baseUrl?: string;
}

export class VisualRunService {
  private readonly runs = new Map<string, LiveVisualRun>();
  private readonly episodeRunner: (options: RunVisualEpisodeOptions) => Promise<VisualRunReport>;
  private readonly providerFactory: () => StructuredProvider | undefined;
  private closed = false;

  constructor(private readonly options: VisualRunServiceOptions) {
    this.episodeRunner = options.episodeRunner ?? runVisualEpisode;
    this.providerFactory = options.providerFactory ?? (() => {
      try {
        return new LocalModelClient(modelOptionsFromEnv("vision"));
      } catch {
        return undefined;
      }
    });
  }

  list(): VisualRunView[] {
    return [...this.runs.values()].map(run => structuredClone(run.view)).reverse();
  }

  get(raw: string): VisualRunView {
    return structuredClone(this.require(raw).view);
  }

  async start(input: VisualRunRequest, startOptions: { origin?: string } = {}): Promise<VisualRunView> {
    if (this.closed) throw runError("VISUAL_RUN_SERVICE_CLOSED");
    const request = VisualRunRequestSchema.parse(input);
    if ([...this.runs.values()].some(run => run.view.state === "running")) throw runError("VISUAL_RUN_BUSY");
    const profile = getGameProfile(request.gameId as GameId);
    const seedPlan = profile.seedPlan(request.seed, request.fixture);
    await mkdir(this.options.outputRoot, { recursive: true });
    const id = randomUUID();
    const directory = join(this.options.outputRoot, id);
    const provider = request.arm === "vlm" ? this.providerFactory() : undefined;
    const run: LiveVisualRun = {
      view: {
        id,
        state: "running",
        request,
        providerFallback: false,
        startedAt: new Date().toISOString(),
        endedAt: null,
        elapsedMs: 0,
        phase: "starting",
        status: null,
        reason: null,
        actions: null,
        attempts: null,
        illegalActions: null,
        modelCalls: null,
        latestFrame: null,
        reading: null,
        plan: null,
        authorizedAction: null,
        oracleChecks: null,
        reportAvailable: false,
        evidenceAvailable: false,
        errorCode: null,
      },
      controller: new AbortController(),
      completion: Promise.resolve(),
      directory,
      latest: null,
      evidence: null,
      evidencePending: null,
      cancelRequested: false,
    };
    this.runs.set(id, run);
    run.completion = this.execute(run, request, profile, seedPlan, provider, startOptions.origin);
    return structuredClone(run.view);
  }

  cancel(raw: string): VisualRunView {
    const run = this.require(raw);
    if (run.view.state !== "running") return structuredClone(run.view);
    run.cancelRequested = true;
    run.controller.abort(new Error("VISUAL_RUN_CANCELLED"));
    return structuredClone(run.view);
  }

  latestFrame(raw: string): { id: string; sha256: string; capturedAtMs: number; width: number; height: number; png: Uint8Array } {
    const run = this.require(raw);
    if (!run.latest) throw runError("VISUAL_RUN_FRAME_NOT_READY");
    return { ...run.latest, png: Uint8Array.from(run.latest.png) };
  }

  async report(raw: string): Promise<VisualRunReport> {
    const run = this.require(raw);
    if (!run.view.reportAvailable) throw runError("VISUAL_RUN_REPORT_NOT_READY");
    return JSON.parse(await readFile(join(run.directory, "report.json"), "utf8")) as VisualRunReport;
  }

  async evidence(raw: string): Promise<{ path: string; sha256: string; files: number }> {
    const run = this.require(raw);
    if (!run.view.reportAvailable) throw runError("VISUAL_RUN_REPORT_NOT_READY");
    if (run.evidence) return run.evidence;
    run.evidencePending ??= createVerifiedEvidenceZip(run.directory, join(run.directory, "evidence.zip"))
      .then(result => { run.evidence = result; return result; });
    return run.evidencePending;
  }

  async close(): Promise<void> {
    this.closed = true;
    const active = [...this.runs.values()].filter(run => run.view.state === "running");
    for (const run of active) {
      run.cancelRequested = true;
      run.controller.abort(new Error("VISUAL_RUN_SERVICE_CLOSED"));
    }
    await Promise.all(active.map(run => run.completion.catch(() => undefined)));
  }

  private require(raw: string): LiveVisualRun {
    if (!RUN_ID.test(raw)) throw runError("VISUAL_RUN_NOT_FOUND");
    const run = this.runs.get(raw);
    if (!run) throw runError("VISUAL_RUN_NOT_FOUND");
    return run;
  }

  private async execute(
    run: LiveVisualRun,
    request: VisualRunRequest,
    profile: ReturnType<typeof getGameProfile>,
    seedPlan: ReturnType<ReturnType<typeof getGameProfile>["seedPlan"]>,
    provider: StructuredProvider | undefined,
    origin: string | undefined,
  ): Promise<void> {
    const startedAtMs = Date.now();
    try {
      const report = await this.episodeRunner({
        runId: run.view.id,
        outputDir: run.directory,
        profile,
        seedPlan,
        arm: request.arm,
        baseUrl: this.options.baseUrl ?? targetUrlFromOrigin(request.gameId as GameId, origin),
        browserChannel: process.env.PLAYRANGER_BROWSER_CHANNEL,
        headed: false,
        modelProvider: provider,
        signal: run.controller.signal,
        timeoutMs: request.timeoutMs,
        maxActions: request.maxActions,
        maxFrames: request.maxFrames,
        onProgress: update => this.applyProgress(run, update),
      });
      run.view.status = report.status;
      run.view.reason = report.reason;
      run.view.actions = report.actions;
      run.view.attempts = report.attempts ?? null;
      run.view.illegalActions = report.illegalActions ?? null;
      run.view.modelCalls = report.modelCalls;
      run.view.reportAvailable = true;
      run.view.evidenceAvailable = await exists(join(run.directory, "manifest.json"));
      run.view.state = run.cancelRequested || run.controller.signal.aborted
        ? "cancelled"
        : report.status === "INCONCLUSIVE" ? "failed" : "completed";
    } catch (error) {
      run.view.state = "failed";
      run.view.errorCode = safeModelError(error);
      run.view.reason = run.view.errorCode;
    } finally {
      run.view.endedAt = new Date().toISOString();
      run.view.elapsedMs = Math.max(0, Date.now() - startedAtMs);
      if (run.view.phase !== "failed") run.view.phase = "finished";
    }
  }

  private applyProgress(run: LiveVisualRun, update: VisualProgressUpdate): void {
    run.view.phase = update.phase;
    run.view.reading = update.reading;
    run.view.plan = update.plan;
    run.view.authorizedAction = update.authorizedAction;
    run.view.oracleChecks = update.oracleChecks;
    if (update.frame) {
      run.latest = {
        id: update.frame.id,
        sha256: update.frame.sha256,
        capturedAtMs: update.frame.capturedAtMs,
        width: update.frame.width,
        height: update.frame.height,
        png: Uint8Array.from(update.frame.png),
      };
      run.view.latestFrame = {
        id: run.latest.id, sha256: run.latest.sha256, capturedAtMs: run.latest.capturedAtMs,
        width: run.latest.width, height: run.latest.height,
      };
    }
    if (update.phase === "failed") run.view.phase = "failed";
  }
}
