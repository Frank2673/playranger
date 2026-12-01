import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import type { VisualFrame, VisualRunReport } from "../packages/protocol/src/visual-agent.ts";
import { createVerifiedEvidenceZip } from "../packages/runner/src/visual-agent/evidence-zip.ts";
import { writeVisualEvidence } from "../packages/runner/src/visual-agent/evidence.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "playranger-evidence-zip-"));
  roots.push(root);
  return root;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function png(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(9, 255);
  raw[0] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array()),
  ]);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function visualFrame(): VisualFrame {
  const bytes = png();
  return {
    id: "frame-000001", binding: "signal-sort-browser", capturedAtMs: 1,
    width: 2, height: 1, sha256: sha256(bytes), png: new Uint8Array(bytes),
  };
}

function report(): VisualRunReport {
  return {
    schemaVersion: "1.0", taskId: "signal-sort.seed-7", target: "signal-sort-browser",
    startedAt: "2026-11-30T00:00:00.000Z", endedAt: "2026-11-30T00:00:01.000Z",
    elapsedMs: 1000, status: "FAIL", reason: "DUPLICATE_SUBMIT_REWARDED", actions: 1, modelCalls: 1,
    provider: { mode: "local-model", model: "vision-test" }, checks: [], anomalies: [],
    branches: { branches: [] }, evidence: {},
    metrics: { perceptionHz: 1, p95ActionLatencyMs: 10, loopProbability: 0, anomalyRecall: null },
    limitations: [], gameId: "signal-sort", profileVersion: "1.0.0", seed: 7,
    fixture: "duplicate-submit", arm: "vlm", layoutSha256: "b".repeat(64),
  };
}

async function finalizedEvidence(): Promise<{ root: string; frame: VisualFrame }> {
  const root = await temporaryRoot();
  const frame = visualFrame();
  const writer = await writeVisualEvidence({
    outputDir: root,
    profile: {
      id: "signal-sort", version: "1.0.0", task: "完成三轮信号匹配",
      viewport: { width: 1440, height: 1050 }, limitations: ["screen-only fixture"],
    },
    seedPlan: {
      gameId: "signal-sort", profileVersion: "1.0.0", seed: 7, fixture: "duplicate-submit",
      layoutSha256: "b".repeat(64), layout: { rounds: ["blue", "red", "blue"] },
    },
    arm: "vlm",
  });
  await writer.frame(frame);
  await writer.progress({ type: "status", atMs: 1, frameId: frame.id, status: "FAIL", reason: "DUPLICATE_SUBMIT_REWARDED" });
  await writer.modelCall({
    requestId: "request-1", requestedModel: "vision-test", responseModel: "vision-test",
    elapsedMs: 10, status: "success", errorCode: null, finishReason: "stop",
    usage: { promptTokens: 100, completionTokens: 20 },
  });
  await writer.writeReport(report());
  await writer.finalize();
  return { root, frame };
}

interface ZipEntry { name: string; bytes: Buffer }

function readZip(bytes: Buffer): ZipEntry[] {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("ZIP_EOCD_MISSING");
  const count = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("ZIP_CENTRAL_INVALID");
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("ZIP_LOCAL_INVALID");
    if (flags & 0x0008 || method !== 0) throw new Error("ZIP_UNSUPPORTED_ENTRY");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(start, start + compressedSize);
    if (data.length !== size || crc32(data) !== crc) throw new Error("ZIP_ENTRY_HASH_INVALID");
    entries.push({ name, bytes: Buffer.from(data) });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function extract(entries: ZipEntry[]): Promise<string> {
  const root = await temporaryRoot();
  for (const entry of entries) {
    const target = join(root, entry.name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.bytes);
  }
  return root;
}

describe("createVerifiedEvidenceZip", () => {
  test("exports exactly manifest files plus manifest and verifies hashes after extraction", async () => {
    const { root } = await finalizedEvidence();
    const destination = join(await temporaryRoot(), "evidence.zip");
    const result = await createVerifiedEvidenceZip(root, destination);
    const bytes = await readFile(destination);
    expect(result).toEqual({ path: destination, sha256: sha256(bytes), files: 9 });
    const entries = readZip(bytes);
    const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8")) as {
      files: Array<{ path: string; sha256: string; bytes: number }>;
    };
    expect(entries.map(entry => entry.name).sort()).toEqual([...manifest.files.map(file => file.path), "manifest.json"].sort());
    const extracted = await extract(entries);
    const extractedManifest = JSON.parse(await readFile(join(extracted, "manifest.json"), "utf8")) as typeof manifest;
    for (const file of extractedManifest.files) {
      const data = await readFile(join(extracted, file.path));
      expect(data.length).toBe(file.bytes);
      expect(sha256(data)).toBe(file.sha256);
    }
  });

  test("rejects a manifest traversal entry", async () => {
    const { root } = await finalizedEvidence();
    const manifestPath = join(root, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.files.push({ path: "../escape", bytes: 0, sha256: "a".repeat(64) });
    await writeFile(manifestPath, JSON.stringify(manifest));
    await expect(createVerifiedEvidenceZip(root, join(await temporaryRoot(), "evidence.zip")))
      .rejects.toThrow("VISUAL_EVIDENCE_PATH_INVALID");
  });

  test("rejects a symlinked evidence directory", async () => {
    const { root, frame } = await finalizedEvidence();
    const outside = await temporaryRoot();
    await writeFile(join(outside, "frame-000001.png"), Buffer.from(frame.png));
    await rm(join(root, "frames"), { recursive: true });
    await symlink(outside, join(root, "frames"), process.platform === "win32" ? "junction" : "dir");
    await expect(createVerifiedEvidenceZip(root, join(await temporaryRoot(), "evidence.zip")))
      .rejects.toThrow("VISUAL_EVIDENCE_SYMLINK");
  });

  test("rejects a missing manifest file", async () => {
    const { root } = await finalizedEvidence();
    await rm(join(root, "actions.jsonl"));
    await expect(createVerifiedEvidenceZip(root, join(await temporaryRoot(), "evidence.zip")))
      .rejects.toThrow("VISUAL_EVIDENCE_MISSING");
  });

  test("rejects a manifest hash mismatch", async () => {
    const { root } = await finalizedEvidence();
    await writeFile(join(root, "report.json"), "{}\n");
    await expect(createVerifiedEvidenceZip(root, join(await temporaryRoot(), "evidence.zip")))
      .rejects.toThrow("VISUAL_EVIDENCE_HASH_MISMATCH");
  });
});
