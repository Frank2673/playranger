import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  VisualEvidenceManifestSchema,
  VisualEvidenceProgressSchema,
  VisualEvidenceProfileSchema,
  VisualEvidenceSeedSchema,
  VisualFrameSchema,
  VisualModelCallAuditSchema,
  VisualRunReportSchema,
  type EvidenceSink,
  type VisualEvidenceManifest,
  type VisualEvidenceProgressInput,
  type VisualFrame,
  type VisualModelCallAudit,
  type VisualRunReport,
} from "../../../protocol/src/visual-agent.ts";
import type { GameProfile, SeedPlan, VisualArm } from "./profile.ts";
import { decodePng } from "./png.ts";

const MAX_FRAMES = 200;
const MAX_DROPPED_FRAME_IDS = 200;
const MAX_PROGRESS_RECORDS = 10_000;
const MAX_MODEL_CALLS = 10_000;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;
const HAS_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

interface Artifact {
  bytes: number;
  sha256: string;
}

type StoredFrame = VisualEvidenceManifest["frames"][number];

export interface VisualEvidenceOptions {
  outputDir: string;
  profile: Pick<GameProfile, "id" | "version" | "task" | "viewport" | "limitations">;
  seedPlan: SeedPlan;
  arm: VisualArm;
}

interface EvidenceMetadata {
  profile: ReturnType<typeof VisualEvidenceProfileSchema.parse>;
  seedPlan: ReturnType<typeof VisualEvidenceSeedSchema.parse>;
  arm: VisualArm;
}

export type VisualEvidenceResult = VisualEvidenceWriter;
export type { VisualEvidenceManifest } from "../../../protocol/src/visual-agent.ts";

function evidenceError(code: string, cause?: unknown): Error {
  const error = new Error(code, cause === undefined ? undefined : { cause });
  error.name = code;
  return error;
}

function sanitizeText(value: string): string {
  return value.replace(CONTROL_CHARACTERS, "?");
}

function sanitize(value: unknown, ancestors = new WeakSet<object>()): unknown {
  if (typeof value === "string") return sanitizeText(value);
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw evidenceError("VISUAL_EVIDENCE_INVALID");

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => sanitize(item, ancestors));
    const entries = Object.entries(value).map(([key, item]) => [sanitizeText(key), sanitize(item, ancestors)] as const);
    return Object.fromEntries(entries);
  } finally {
    ancestors.delete(value);
  }
}

export function safeRelativePath(value: string): string {
  if (
    !value
    || value.length > 512
    || HAS_CONTROL_CHARACTERS.test(value)
    || value.includes("\\")
    || isAbsolute(value)
    || /^[a-zA-Z]:/.test(value)
  ) {
    throw evidenceError("VISUAL_EVIDENCE_PATH_INVALID");
  }
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    throw evidenceError("VISUAL_EVIDENCE_PATH_INVALID");
  }
  return value;
}

function contained(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

async function lstatIfPresent(target: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function markdownText(value: string): string {
  return value.replace(/([\\`*_[\]<>])/g, "\\$1");
}

function markdownCell(value: string): string {
  return markdownText(value).replace(/\|/g, "\\|");
}

function renderMarkdown(report: VisualRunReport): string {
  const lines = [
    "# Visual Run Report",
    "",
    `- Status: **${report.status}**`,
    `- Task: \`${markdownText(report.taskId)}\``,
    `- Target: \`${markdownText(report.target)}\``,
    `- Started: ${report.startedAt}`,
    `- Ended: ${report.endedAt}`,
    `- Elapsed: ${report.elapsedMs} ms`,
    `- Actions: ${report.actions}; model calls: ${report.modelCalls}`,
    `- Provider: ${report.provider.mode} / ${markdownText(report.provider.model)}`,
    `- Reason: ${markdownText(report.reason)}`,
    "",
    "## Checks",
    "",
  ];

  if (report.checks.length === 0) lines.push("No checks recorded.");
  else {
    lines.push("| ID | Status | Frames | Detail |", "| --- | --- | --- | --- |");
    for (const check of report.checks) {
      lines.push(`| ${markdownCell(check.id)} | ${check.status} | ${markdownCell(check.frameIds.join(", "))} | ${markdownCell(check.detail)} |`);
    }
  }

  lines.push("", "## Anomalies", "");
  if (report.anomalies.length === 0) lines.push("No anomalies recorded.");
  else {
    lines.push("| ID | Kind | At (ms) | Frame | Action | Detail |", "| --- | --- | ---: | --- | --- | --- |");
    for (const anomaly of report.anomalies) {
      lines.push(`| ${markdownCell(anomaly.id)} | ${markdownCell(anomaly.kind)} | ${anomaly.atMs} | ${markdownCell(anomaly.frameId ?? "")} | ${anomaly.action} | ${markdownCell(anomaly.detail)} |`);
    }
  }

  lines.push("", "## Branch Coverage", "");
  if (report.branches.branches.length === 0) lines.push("No branches recorded.");
  else {
    lines.push("| Branch | Visits | Outcome | Frames |", "| --- | ---: | --- | --- |");
    for (const branch of report.branches.branches) {
      lines.push(`| ${markdownCell(branch.id)} | ${branch.visits} | ${branch.outcome} | ${markdownCell(branch.frameIds.join(", "))} |`);
    }
  }

  lines.push("", "## Evidence", "");
  const evidencePaths = Object.keys(report.evidence).sort();
  if (evidencePaths.length === 0) lines.push("No evidence references recorded.");
  else for (const path of evidencePaths) lines.push(`- \`${path}\`: \`${report.evidence[path]}\``);

  lines.push(
    "",
    "## Metrics",
    "",
    `- Perception: ${report.metrics.perceptionHz} Hz`,
    `- P95 action latency: ${report.metrics.p95ActionLatencyMs} ms`,
    `- Loop probability: ${report.metrics.loopProbability}`,
    `- Anomaly recall: ${report.metrics.anomalyRecall ?? "not-applicable"}`,
    "",
    "## Limitations",
    "",
  );
  if (report.limitations.length === 0) lines.push("No limitations recorded.");
  else for (const limitation of report.limitations) lines.push(`- ${markdownText(limitation)}`);
  return `${lines.join("\n")}\n`;
}

export class VisualEvidenceWriter implements EvidenceSink {
  private readonly artifacts = new Map<string, Artifact>();
  private readonly actionLines: string[] = [];
  private readonly progressLines: string[] = [];
  private readonly modelCallLines: string[] = [];
  private readonly frames: StoredFrame[] = [];
  private readonly frameIds = new Set<string>();
  private readonly droppedFrameIds: string[] = [];
  private droppedFrameCount = 0;
  private report: VisualRunReport | undefined;
  private finalized = false;
  private tail: Promise<void> = Promise.resolve();

  private constructor(
    private readonly root: string,
    private readonly metadata?: EvidenceMetadata,
  ) {}

  static async create(runRoot: string): Promise<VisualEvidenceWriter> {
    const requestedRoot = resolve(runRoot);
    await mkdir(requestedRoot, { recursive: true });
    const root = await realpath(requestedRoot);
    const writer = new VisualEvidenceWriter(root);
    await writer.initialize();
    return writer;
  }

  static async createWithMetadata(
    runRoot: string,
    metadata: EvidenceMetadata,
  ): Promise<VisualEvidenceWriter> {
    const requestedRoot = resolve(runRoot);
    await mkdir(requestedRoot, { recursive: true });
    const root = await realpath(requestedRoot);
    const writer = new VisualEvidenceWriter(root, metadata);
    await writer.initialize();
    return writer;
  }

  private async initialize(): Promise<void> {
    await this.assertArtifactPath("frames", true);
    await mkdir(join(this.root, "frames"));
    await this.assertArtifactPath("frames", true);
    await this.writeArtifact("actions.jsonl", Buffer.alloc(0));
    await this.writeArtifact("progress.jsonl", Buffer.alloc(0));
    if (this.metadata) {
      await this.writeArtifact("profile.json", Buffer.from(`${JSON.stringify(this.metadata.profile, null, 2)}\n`));
      await this.writeArtifact("seed.json", Buffer.from(`${JSON.stringify(this.metadata.seedPlan, null, 2)}\n`));
      if (this.metadata.arm === "vlm") {
        await this.writeArtifact("model-calls.jsonl", Buffer.alloc(0));
      }
    }
  }

  async frame(frame: VisualFrame): Promise<void> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      const parsed = VisualFrameSchema.safeParse(frame);
      if (!parsed.success) throw evidenceError("VISUAL_EVIDENCE_FRAME_INVALID", parsed.error);
      const bytes = Buffer.from(parsed.data.png);
      if (createHash("sha256").update(bytes).digest("hex") !== parsed.data.sha256) {
        throw evidenceError("VISUAL_EVIDENCE_FRAME_HASH");
      }

      let decoded;
      try {
        decoded = decodePng(bytes);
      } catch (error) {
        throw evidenceError("VISUAL_EVIDENCE_PNG_INVALID", error);
      }
      if (decoded.width !== parsed.data.width || decoded.height !== parsed.data.height) {
        throw evidenceError("VISUAL_EVIDENCE_FRAME_LAYOUT_MISMATCH");
      }

      if (this.frames.length >= MAX_FRAMES) {
        this.droppedFrameCount++;
        const frameId = sanitizeText(parsed.data.id);
        if (this.droppedFrameIds.length < MAX_DROPPED_FRAME_IDS) this.droppedFrameIds.push(frameId);
        return;
      }

      const path = `frames/frame-${String(this.frames.length + 1).padStart(6, "0")}.png`;
      await this.writeArtifact(path, bytes);
      const frameId = sanitizeText(parsed.data.id);
      this.frames.push({
        path,
        frameId,
        binding: sanitizeText(parsed.data.binding),
        capturedAtMs: parsed.data.capturedAtMs,
        width: parsed.data.width,
        height: parsed.data.height,
        sha256: parsed.data.sha256,
      });
      this.frameIds.add(frameId);
    });
  }

  async action(event: Record<string, unknown>): Promise<void> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      const sanitized = sanitize(event);
      if (sanitized === null || typeof sanitized !== "object" || Array.isArray(sanitized)) {
        throw evidenceError("VISUAL_EVIDENCE_ACTION_INVALID");
      }
      let line: string;
      try {
        line = JSON.stringify(sanitized);
      } catch (error) {
        throw evidenceError("VISUAL_EVIDENCE_ACTION_INVALID", error);
      }
      const lines = [...this.actionLines, `${line}\n`];
      await this.writeArtifact("actions.jsonl", Buffer.from(lines.join("")));
      this.actionLines.push(`${line}\n`);
    });
  }

  async progress(event: VisualEvidenceProgressInput): Promise<void> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      if (this.progressLines.length >= MAX_PROGRESS_RECORDS) {
        throw evidenceError("VISUAL_EVIDENCE_PROGRESS_LIMIT");
      }
      const parsed = VisualEvidenceProgressSchema.safeParse(sanitize({
        ...event,
        sequence: this.progressLines.length + 1,
      }));
      if (!parsed.success) throw evidenceError("VISUAL_EVIDENCE_PROGRESS_INVALID", parsed.error);
      const line = `${JSON.stringify(parsed.data)}\n`;
      await this.writeArtifact("progress.jsonl", Buffer.from([...this.progressLines, line].join("")));
      this.progressLines.push(line);
    });
  }

  async modelCall(event: VisualModelCallAudit): Promise<void> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      if (this.metadata?.arm !== "vlm") {
        throw evidenceError("VISUAL_EVIDENCE_MODEL_CALL_NOT_ALLOWED");
      }
      if (this.modelCallLines.length >= MAX_MODEL_CALLS) {
        throw evidenceError("VISUAL_EVIDENCE_MODEL_CALL_LIMIT");
      }
      const parsed = VisualModelCallAuditSchema.safeParse(sanitize(event));
      if (!parsed.success) throw evidenceError("VISUAL_EVIDENCE_MODEL_CALL_INVALID", parsed.error);
      const line = `${JSON.stringify(parsed.data)}\n`;
      await this.writeArtifact("model-calls.jsonl", Buffer.from([...this.modelCallLines, line].join("")));
      this.modelCallLines.push(line);
    });
  }

  async writeReport(report: VisualRunReport): Promise<void> {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      const sanitized = sanitize(report);
      const parsed = VisualRunReportSchema.safeParse(sanitized);
      if (!parsed.success) throw evidenceError("VISUAL_EVIDENCE_REPORT_INVALID", parsed.error);
      this.validateReportMetadata(parsed.data);
      for (const path of Object.keys(parsed.data.evidence)) safeRelativePath(path);
      await this.writeArtifact("report.json", Buffer.from(`${JSON.stringify(parsed.data, null, 2)}\n`));
      await this.writeArtifact("report.md", Buffer.from(renderMarkdown(parsed.data)));
      this.report = parsed.data;
    });
  }

  async finalize(): Promise<void> {
    return this.enqueue(async () => {
      if (this.finalized) return;
      if (!this.report) throw evidenceError("VISUAL_EVIDENCE_REPORT_MISSING");
      if (this.report.status === "PASS" && this.droppedFrameCount > 0) {
        throw evidenceError("VISUAL_EVIDENCE_FRAMES_TRUNCATED");
      }
      await this.validateReportEvidence(this.report);

      const manifest = VisualEvidenceManifestSchema.parse({
        schemaVersion: "1.0",
        files: [...this.artifacts.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([path, artifact]) => ({ path, ...artifact })),
        frames: this.frames,
        actionCount: this.actionLines.length,
        frameCount: this.frames.length,
        framesTruncated: this.droppedFrameCount > 0,
        droppedFrameCount: this.droppedFrameCount,
        droppedFrames: this.droppedFrameIds,
      });
      await this.writeArtifact("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
      this.finalized = true;
    });
  }

  private assertOpen(): void {
    if (this.finalized) throw evidenceError("VISUAL_EVIDENCE_FINALIZED");
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async assertArtifactPath(path: string, directory = false): Promise<string> {
    safeRelativePath(path);
    let current = this.root;
    const parts = path.split("/");
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const stat = await lstatIfPresent(current);
      if (stat?.isSymbolicLink()) throw evidenceError("VISUAL_EVIDENCE_SYMLINK");
      const final = index === parts.length - 1;
      if (stat && !final && !stat.isDirectory()) throw evidenceError("VISUAL_EVIDENCE_PATH_INVALID");
      if (stat && final && directory && !stat.isDirectory()) throw evidenceError("VISUAL_EVIDENCE_PATH_INVALID");
      if (stat) {
        const real = await realpath(current);
        if (!contained(this.root, real)) throw evidenceError("VISUAL_EVIDENCE_SYMLINK");
      }
    }
    return current;
  }

  private async writeArtifact(path: string, bytes: Buffer): Promise<void> {
    const target = await this.assertArtifactPath(path);
    const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { flag: "wx" });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    this.artifacts.set(path, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }

  private validateReportMetadata(report: VisualRunReport): void {
    if (!this.metadata) return;
    const expected = {
      gameId: this.metadata.profile.id,
      profileVersion: this.metadata.profile.version,
      seed: this.metadata.seedPlan.seed,
      fixture: this.metadata.seedPlan.fixture,
      arm: this.metadata.arm,
      layoutSha256: this.metadata.seedPlan.layoutSha256,
    } as const;
    for (const [key, value] of Object.entries(expected)) {
      if (report[key as keyof typeof expected] !== value) {
        throw evidenceError("VISUAL_EVIDENCE_METADATA_MISMATCH");
      }
    }
    if (this.metadata.arm === "baseline" && report.modelCalls !== 0) {
      throw evidenceError("VISUAL_EVIDENCE_METADATA_MISMATCH");
    }
    if (this.metadata.arm === "vlm" && report.modelCalls !== this.modelCallLines.length) {
      throw evidenceError("VISUAL_EVIDENCE_MODEL_AUDIT_MISMATCH");
    }
  }

  private async validateReportEvidence(report: VisualRunReport): Promise<void> {
    const referencedFrames = new Set<string>();
    for (const check of report.checks) for (const frameId of check.frameIds) referencedFrames.add(frameId);
    for (const anomaly of report.anomalies) if (anomaly.frameId) referencedFrames.add(anomaly.frameId);
    for (const branch of report.branches.branches) for (const frameId of branch.frameIds) referencedFrames.add(frameId);
    for (const frameId of referencedFrames) {
      if (!this.frameIds.has(frameId)) throw evidenceError("VISUAL_EVIDENCE_MISSING_FRAME");
    }

    for (const [path, expectedHash] of Object.entries(report.evidence)) {
      safeRelativePath(path);
      const artifact = this.artifacts.get(path);
      if (!artifact) throw evidenceError("VISUAL_EVIDENCE_MISSING");
      const target = await this.assertArtifactPath(path);
      const stat = await lstatIfPresent(target);
      if (!stat || !stat.isFile()) throw evidenceError("VISUAL_EVIDENCE_MISSING");
      const bytes = await readFile(target);
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (actualHash !== expectedHash || actualHash !== artifact.sha256) {
        throw evidenceError("VISUAL_EVIDENCE_HASH_MISMATCH");
      }
    }
  }
}

export async function createVisualEvidence(runRoot: string): Promise<VisualEvidenceWriter> {
  return VisualEvidenceWriter.create(runRoot);
}

export async function writeVisualEvidence(
  options: VisualEvidenceOptions,
): Promise<VisualEvidenceResult> {
  if (!options || typeof options.outputDir !== "string" || !options.outputDir.trim()) {
    throw evidenceError("VISUAL_EVIDENCE_OUTPUT_INVALID");
  }
  const profile = VisualEvidenceProfileSchema.safeParse(sanitize({
    schemaVersion: "1.0",
    id: options.profile.id,
    version: options.profile.version,
    task: options.profile.task,
    viewport: options.profile.viewport,
    limitations: options.profile.limitations,
  }));
  if (!profile.success) throw evidenceError("VISUAL_EVIDENCE_PROFILE_INVALID", profile.error);
  const seedPlan = VisualEvidenceSeedSchema.safeParse(sanitize({
    schemaVersion: "1.0",
    ...options.seedPlan,
  }));
  if (!seedPlan.success) throw evidenceError("VISUAL_EVIDENCE_SEED_INVALID", seedPlan.error);
  if (
    profile.data.id !== seedPlan.data.gameId
    || profile.data.version !== seedPlan.data.profileVersion
  ) {
    throw evidenceError("VISUAL_EVIDENCE_METADATA_MISMATCH");
  }
  if (options.arm !== "baseline" && options.arm !== "vlm") {
    throw evidenceError("VISUAL_EVIDENCE_ARM_INVALID");
  }
  return VisualEvidenceWriter.createWithMetadata(options.outputDir, {
    profile: profile.data,
    seedPlan: seedPlan.data,
    arm: options.arm,
  });
}
