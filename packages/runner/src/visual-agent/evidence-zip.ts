import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  VisualEvidenceManifestSchema,
  VisualEvidenceProfileSchema,
  VisualEvidenceProgressSchema,
  VisualEvidenceSeedSchema,
  VisualModelCallAuditSchema,
  VisualRunReportSchema,
  type VisualEvidenceManifest,
} from "../../../protocol/src/visual-agent.ts";
import { safeRelativePath } from "./evidence.ts";

const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_STORED = 0;
const ZIP_DOS_TIME = 0;
const ZIP_DOS_DATE = 0x0021;

interface ArchiveEntry {
  name: string;
  bytes: Buffer;
}

interface LoadedEvidence {
  root: string;
  manifest: VisualEvidenceManifest;
  files: Map<string, Buffer>;
}

function zipError(code: string, cause?: unknown): Error {
  const error = new Error(code, cause === undefined ? undefined : { cause });
  error.name = code;
  return error;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

async function assertEvidencePath(root: string, path: string, directory = false): Promise<string> {
  safeRelativePath(path);
  let current = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = await lstatIfPresent(current);
    if (!stat) throw zipError("VISUAL_EVIDENCE_MISSING");
    if (stat.isSymbolicLink()) throw zipError("VISUAL_EVIDENCE_SYMLINK");
    const final = index === parts.length - 1;
    if (!final && !stat.isDirectory()) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
    if (final && directory && !stat.isDirectory()) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
    if (final && !directory && !stat.isFile()) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
    const real = await realpath(current);
    if (!contained(root, real)) throw zipError("VISUAL_EVIDENCE_SYMLINK");
  }
  return current;
}

async function readEvidenceFile(root: string, path: string): Promise<Buffer> {
  const target = await assertEvidencePath(root, path);
  return readFile(target);
}

function parseJson(text: string, code: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw zipError(code, error);
  }
}

function jsonLines(bytes: Buffer, code: string): unknown[] {
  const text = bytes.toString("utf8");
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map(line => parseJson(line, code));
}

function validateUniquePaths(paths: readonly string[]): void {
  const seen = new Set<string>();
  for (const path of paths) {
    safeRelativePath(path);
    const key = path.toLowerCase();
    if (seen.has(key)) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
    seen.add(key);
  }
}

function validateReportReferences(
  report: ReturnType<typeof VisualRunReportSchema.parse>,
  manifest: VisualEvidenceManifest,
  files: ReadonlyMap<string, Buffer>,
): void {
  if (report.status === "PASS" && manifest.framesTruncated) {
    throw zipError("VISUAL_EVIDENCE_FRAMES_TRUNCATED");
  }
  const frameIds = new Set(manifest.frames.map(frame => frame.frameId));
  for (const check of report.checks) {
    for (const frameId of check.frameIds) {
      if (!frameIds.has(frameId)) throw zipError("VISUAL_EVIDENCE_MISSING_FRAME");
    }
  }
  for (const anomaly of report.anomalies) {
    if (anomaly.frameId && !frameIds.has(anomaly.frameId)) {
      throw zipError("VISUAL_EVIDENCE_MISSING_FRAME");
    }
  }
  for (const branch of report.branches.branches) {
    for (const frameId of branch.frameIds) {
      if (!frameIds.has(frameId)) throw zipError("VISUAL_EVIDENCE_MISSING_FRAME");
    }
  }
  if (report.initialFrameSha256) {
    if (manifest.frames[0]?.sha256 !== report.initialFrameSha256) {
      throw zipError("VISUAL_EVIDENCE_INITIAL_FRAME_MISMATCH");
    }
  }
  for (const [path, expectedHash] of Object.entries(report.evidence)) {
    safeRelativePath(path);
    const bytes = files.get(path);
    if (!bytes) throw zipError("VISUAL_EVIDENCE_MISSING");
    if (sha256(bytes) !== expectedHash) throw zipError("VISUAL_EVIDENCE_HASH_MISMATCH");
  }
}

async function loadVerifiedEvidence(runDirectory: string): Promise<LoadedEvidence> {
  const requestedRoot = resolve(runDirectory);
  const rootStat = await lstatIfPresent(requestedRoot);
  if (!rootStat) throw zipError("VISUAL_EVIDENCE_MISSING");
  if (rootStat.isSymbolicLink()) throw zipError("VISUAL_EVIDENCE_SYMLINK");
  if (!rootStat.isDirectory()) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
  const root = await realpath(requestedRoot);

  const manifestBytes = await readEvidenceFile(root, "manifest.json");
  const manifestParsed = VisualEvidenceManifestSchema.safeParse(parseJson(
    manifestBytes.toString("utf8"),
    "VISUAL_EVIDENCE_MANIFEST_INVALID",
  ));
  if (!manifestParsed.success) throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID", manifestParsed.error);
  const manifest = manifestParsed.data;
  const manifestPaths = manifest.files.map(file => file.path);
  validateUniquePaths(manifestPaths);
  if (manifestPaths.includes("manifest.json")) throw zipError("VISUAL_EVIDENCE_PATH_INVALID");
  if (manifest.frameCount !== manifest.frames.length) throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID");
  if (manifest.framesTruncated !== (manifest.droppedFrameCount > 0)) {
    throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID");
  }
  if (manifest.droppedFrames.length > manifest.droppedFrameCount) {
    throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID");
  }
  validateUniquePaths(manifest.frames.map(frame => frame.path));
  validateUniquePaths(manifest.frames.map(frame => frame.frameId));

  const required = new Set([
    "actions.jsonl", "progress.jsonl", "profile.json", "seed.json", "report.json", "report.md",
  ]);
  for (const path of required) {
    if (!manifestPaths.includes(path)) throw zipError("VISUAL_EVIDENCE_MISSING");
  }

  const files = new Map<string, Buffer>();
  for (const file of manifest.files) {
    const target = await assertEvidencePath(root, file.path);
    const stat = await lstatIfPresent(target);
    if (!stat || !stat.isFile()) throw zipError("VISUAL_EVIDENCE_MISSING");
    if (stat.size !== file.bytes) throw zipError("VISUAL_EVIDENCE_HASH_MISMATCH");
    const bytes = await readFile(target);
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
      throw zipError("VISUAL_EVIDENCE_HASH_MISMATCH");
    }
    files.set(file.path, bytes);
  }

  const profileParsed = VisualEvidenceProfileSchema.safeParse(parseJson(
    files.get("profile.json")!.toString("utf8"),
    "VISUAL_EVIDENCE_PROFILE_INVALID",
  ));
  if (!profileParsed.success) throw zipError("VISUAL_EVIDENCE_PROFILE_INVALID", profileParsed.error);
  const seedParsed = VisualEvidenceSeedSchema.safeParse(parseJson(
    files.get("seed.json")!.toString("utf8"),
    "VISUAL_EVIDENCE_SEED_INVALID",
  ));
  if (!seedParsed.success) throw zipError("VISUAL_EVIDENCE_SEED_INVALID", seedParsed.error);
  const reportParsed = VisualRunReportSchema.safeParse(parseJson(
    files.get("report.json")!.toString("utf8"),
    "VISUAL_EVIDENCE_REPORT_INVALID",
  ));
  if (!reportParsed.success) throw zipError("VISUAL_EVIDENCE_REPORT_INVALID", reportParsed.error);

  const profile = profileParsed.data;
  const seed = seedParsed.data;
  const report = reportParsed.data;
  if (
    profile.id !== seed.gameId
    || profile.version !== seed.profileVersion
    || report.gameId !== profile.id
    || report.profileVersion !== profile.version
    || report.seed !== seed.seed
    || report.fixture !== seed.fixture
    || report.layoutSha256 !== seed.layoutSha256
  ) {
    throw zipError("VISUAL_EVIDENCE_METADATA_MISMATCH");
  }
  if (report.arm === "baseline") {
    if (report.modelCalls !== 0 || files.has("model-calls.jsonl")) {
      throw zipError("VISUAL_EVIDENCE_MODEL_CALL_NOT_ALLOWED");
    }
  } else if (report.arm === "vlm") {
    if (!files.has("model-calls.jsonl")) throw zipError("VISUAL_EVIDENCE_MISSING");
    const audits = jsonLines(files.get("model-calls.jsonl")!, "VISUAL_EVIDENCE_MODEL_CALL_INVALID");
    if (audits.length !== report.modelCalls) throw zipError("VISUAL_EVIDENCE_MODEL_AUDIT_MISMATCH");
    for (const audit of audits) {
      const parsed = VisualModelCallAuditSchema.safeParse(audit);
      if (!parsed.success) throw zipError("VISUAL_EVIDENCE_MODEL_CALL_INVALID", parsed.error);
    }
    if (report.modelUsage && report.modelUsage.calls !== report.modelCalls) {
      throw zipError("VISUAL_EVIDENCE_MODEL_AUDIT_MISMATCH");
    }
  } else {
    throw zipError("VISUAL_EVIDENCE_METADATA_MISMATCH");
  }

  const actions = jsonLines(files.get("actions.jsonl")!, "VISUAL_EVIDENCE_ACTION_INVALID");
  if (actions.length !== manifest.actionCount) throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID");
  for (const action of actions) {
    if (action === null || typeof action !== "object" || Array.isArray(action)) {
      throw zipError("VISUAL_EVIDENCE_ACTION_INVALID");
    }
  }

  const progress = jsonLines(files.get("progress.jsonl")!, "VISUAL_EVIDENCE_PROGRESS_INVALID");
  for (const [index, event] of progress.entries()) {
    const parsed = VisualEvidenceProgressSchema.safeParse(event);
    if (!parsed.success || parsed.data.sequence !== index + 1) {
      throw zipError("VISUAL_EVIDENCE_PROGRESS_INVALID", parsed.success ? undefined : parsed.error);
    }
    if (parsed.data.frameId && !manifest.frames.some(frame => frame.frameId === parsed.data.frameId)) {
      throw zipError("VISUAL_EVIDENCE_MISSING_FRAME");
    }
  }

  const frameByPath = new Map(manifest.frames.map(frame => [frame.path, frame]));
  for (const frame of manifest.frames) {
    const bytes = files.get(frame.path);
    if (!bytes || sha256(bytes) !== frame.sha256) throw zipError("VISUAL_EVIDENCE_HASH_MISMATCH");
  }
  for (const path of files.keys()) {
    if (path.startsWith("frames/") && !frameByPath.has(path)) {
      throw zipError("VISUAL_EVIDENCE_MANIFEST_INVALID");
    }
  }

  validateReportReferences(report, manifest, files);
  return { root, manifest, files };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function buildZip(entries: ArchiveEntry[]): Buffer {
  if (entries.length > 0xffff) throw zipError("VISUAL_EVIDENCE_ZIP_TOO_LARGE");
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.bytes);
    if (name.length > 0xffff || entry.bytes.length > 0xffffffff || offset > 0xffffffff) {
      throw zipError("VISUAL_EVIDENCE_ZIP_TOO_LARGE");
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(ZIP_LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(ZIP_UTF8_FLAG, 6);
    local.writeUInt16LE(ZIP_STORED, 8);
    local.writeUInt16LE(ZIP_DOS_TIME, 10);
    local.writeUInt16LE(ZIP_DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.bytes.length, 18);
    local.writeUInt32LE(entry.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, entry.bytes);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(ZIP_CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(ZIP_UTF8_FLAG, 8);
    central.writeUInt16LE(ZIP_STORED, 10);
    central.writeUInt16LE(ZIP_DOS_TIME, 12);
    central.writeUInt16LE(ZIP_DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.bytes.length, 20);
    central.writeUInt32LE(entry.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + entry.bytes.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  if (offset > 0xffffffff || centralDirectory.length > 0xffffffff) {
    throw zipError("VISUAL_EVIDENCE_ZIP_TOO_LARGE");
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(ZIP_EOCD_SIGNATURE, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

function requireRange(bytes: Buffer, offset: number, length: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length) {
    throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  }
}

function parseZip(bytes: Buffer): ArchiveEntry[] {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  requireRange(bytes, eocd, 22);
  if (bytes.readUInt32LE(eocd) !== ZIP_EOCD_SIGNATURE) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  const commentLength = bytes.readUInt16LE(eocd + 20);
  if (eocd + 22 + commentLength !== bytes.length) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries || totalEntries === 0xffff) {
    throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  }
  requireRange(bytes, centralOffset, centralSize);
  if (centralOffset + centralSize !== eocd) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");

  const entries: ArchiveEntry[] = [];
  const names = new Set<string>();
  let offset = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    requireRange(bytes, offset, 46);
    if (bytes.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const checksum = bytes.readUInt32LE(offset + 16);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    requireRange(bytes, offset + 46, nameLength + extraLength + commentLength);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    safeRelativePath(name);
    const key = name.toLowerCase();
    if (names.has(key)) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    names.add(key);
    if (flags !== ZIP_UTF8_FLAG || method !== ZIP_STORED || compressedSize !== size) {
      throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    }

    requireRange(bytes, localOffset, 30);
    if (bytes.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    if (
      bytes.readUInt16LE(localOffset + 6) !== flags
      || bytes.readUInt16LE(localOffset + 8) !== method
      || bytes.readUInt32LE(localOffset + 14) !== checksum
      || bytes.readUInt32LE(localOffset + 18) !== size
      || bytes.readUInt32LE(localOffset + 22) !== size
    ) {
      throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    requireRange(bytes, localOffset + 30, localNameLength + localExtraLength);
    if (bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString("utf8") !== name) {
      throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    }
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    requireRange(bytes, dataOffset, size);
    const data = Buffer.from(bytes.subarray(dataOffset, dataOffset + size));
    if (crc32(data) !== checksum) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    entries.push({ name, bytes: data });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset !== centralOffset + centralSize) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  return entries;
}

async function extractAndVerify(entries: ArchiveEntry[], expected: ReadonlyMap<string, Buffer>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "playranger-evidence-verify-"));
  try {
    for (const entry of entries) {
      safeRelativePath(entry.name);
      const target = join(root, entry.name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, entry.bytes, { flag: "wx" });
      if (!expected.get(entry.name)?.equals(entry.bytes)) throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
    }
    await loadVerifiedEvidence(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function createVerifiedEvidenceZip(
  runDirectory: string,
  destination: string,
): Promise<{ path: string; sha256: string; files: number }> {
  const loaded = await loadVerifiedEvidence(runDirectory);
  const entries: ArchiveEntry[] = [
    { name: "manifest.json", bytes: await readEvidenceFile(loaded.root, "manifest.json") },
    ...[...loaded.files.entries()]
      .sort(([left], [right]) => comparePaths(left, right))
      .map(([name, bytes]) => ({ name, bytes })),
  ];
  const archive = buildZip(entries);
  const parsed = parseZip(archive);
  const expected = new Map(entries.map(entry => [entry.name, entry.bytes]));
  if (parsed.length !== entries.length || parsed.some(entry => !expected.has(entry.name))) {
    throw zipError("VISUAL_EVIDENCE_ZIP_INVALID");
  }
  await extractAndVerify(parsed, expected);

  const target = resolve(destination);
  await mkdir(dirname(target), { recursive: true });
  const existing = await lstatIfPresent(target);
  if (existing) throw zipError("VISUAL_EVIDENCE_ZIP_EXISTS");
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, archive, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
  return { path: target, sha256: sha256(archive), files: entries.length };
}
