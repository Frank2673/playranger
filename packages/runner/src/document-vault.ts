import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as z from "zod";
import { canonical } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";
import { PatrolResultSchema, type PatrolResult } from "./patrol-schema.ts";

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const snapshotIdSchema = z.string().regex(/^snapshot-[a-f0-9-]{36}$/);
export function safeDocumentPath(value: string): string {
  if (!value || isAbsolute(value) || /[\\:*?<>|]/.test(value)
    || value.split("/").some(part => !part || part === "." || part === ".." || part.startsWith("."))
    || ![".md", ".txt", ".rst", ".adoc"].includes(extname(value).toLowerCase())
    || /(?:secret|credential|private.?key|api.?key|token|password|id_rsa|id_ed25519|workbuddy)/i.test(value)) {
    throw new Error("VAULT_DOCUMENT_NOT_ALLOWED");
  }
  return value;
}
const ManifestSchema = z.object({
  version: z.literal("0.1"), tool: z.literal("PlayRaanger"),
  projectId: idSchema, projectKey: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotId: snapshotIdSchema, createdAt: z.string(),
  parentId: snapshotIdSchema.nullable(),
  files: z.array(z.object({
    path: z.string().refine(path => { try { safeDocumentPath(path); return true; } catch { return false; } }),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().min(0).max(1_000_000),
  }).strict()).min(1).max(100),
}).strict();
export type DocumentSnapshot = z.infer<typeof ManifestSchema>;
export interface ProjectMemoryEntry {
  version: "0.1"; projectId: string; projectKey: string;
  type: "document-snapshot" | "restore-copy" | "patrol-result";
  evidenceId: string; recordedAt: string;
  facts: { files?: number; findings?: number; status?: string };
  source: "tool-observed"; modelTraining: false;
}
const MemorySchema = z.object({
  version: z.literal("0.1"), projectId: idSchema,
  projectKey: z.string().regex(/^[a-f0-9]{64}$/),
  type: z.enum(["document-snapshot", "restore-copy", "patrol-result"]),
  evidenceId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/), recordedAt: z.string().max(80),
  facts: z.object({
    files: z.number().int().min(0).max(100).optional(),
    findings: z.number().int().min(0).max(200).optional(),
    status: z.string().max(80).optional(),
  }).strict(),
  source: z.literal("tool-observed"), modelTraining: z.literal(false),
}).strict();
async function checkedDirectory(path: string, create = false): Promise<string> {
  if (create) {
    const parent = await checkedDirectory(dirname(path));
    try { await mkdir(join(parent, basename(path))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  const absolute = resolve(path);
  const parts: string[] = [];
  let cursor = absolute;
  while (dirname(cursor) !== cursor) { parts.unshift(cursor); cursor = dirname(cursor); }
  for (const part of parts) {
    const info = await lstat(part);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("VAULT_UNSAFE_PATH");
  }
  return realpath(absolute);
}
async function projectDirectory(vaultRoot: string, projectRoot: string, projectId: string) {
  idSchema.parse(projectId);
  const actualRoot = await checkedDirectory(projectRoot);
  if (/(?:^|[\\/])\.(?:workbuddy|codex|ssh|aws)(?:[\\/]|$)/i.test(actualRoot)) throw new Error("VAULT_UNSAFE_PATH");
  const store = await checkedDirectory(vaultRoot, true);
  const projectKey = sha256(canonical({ projectId, root: process.platform === "win32" ? actualRoot.toLowerCase() : actualRoot }));
  const directory = await checkedDirectory(join(store, `${projectId}-${projectKey.slice(0, 16)}`), true);
  return { actualRoot, directory, projectKey };
}
async function insideDocument(root: string, name: string): Promise<string> {
  safeDocumentPath(name);
  const file = resolve(root, name);
  const rel = relative(root, file);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("VAULT_UNSAFE_PATH");
  await checkedDirectory(dirname(file));
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > 1_000_000) throw new Error("VAULT_DOCUMENT_NOT_ALLOWED");
  return file;
}
async function readSnapshot(directory: string, id: string, projectId: string, projectKey: string): Promise<DocumentSnapshot> {
  snapshotIdSchema.parse(id);
  const snapshots = await checkedDirectory(join(directory, "snapshots"));
  const path = join(snapshots, `${id}.json`);
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile() || info.size > 262144) throw new Error("VAULT_UNSAFE_PATH");
  const text = await readFile(path, "utf8");
  const checksumPath = join(snapshots, `${id}.sha256`);
  if ((await lstat(checksumPath)).isSymbolicLink()) throw new Error("VAULT_UNSAFE_PATH");
  const checksum = (await readFile(checksumPath, "utf8")).trim();
  if (sha256(text) !== checksum) throw new Error("VAULT_INTEGRITY_FAILED");
  const manifest = ManifestSchema.parse(JSON.parse(text));
  if (manifest.snapshotId !== id || manifest.projectId !== projectId || manifest.projectKey !== projectKey) {
    throw new Error("VAULT_PROJECT_MISMATCH");
  }
  if (new Set(manifest.files.map(file => file.path)).size !== manifest.files.length) throw new Error("VAULT_INTEGRITY_FAILED");
  return manifest;
}
export async function listDocumentSnapshots(vaultRoot: string, projectRoot: string, projectId: string): Promise<DocumentSnapshot[]> {
  const { directory, projectKey } = await projectDirectory(vaultRoot, projectRoot, projectId);
  const snapshots = await checkedDirectory(join(directory, "snapshots"), true);
  const names = (await readdir(snapshots)).filter(name => /^snapshot-[a-f0-9-]{36}\.json$/.test(name)).sort();
  if (names.length > 1000) throw new Error("VAULT_LIMIT_EXCEEDED");
  const results: DocumentSnapshot[] = [];
  for (const name of names) results.push(await readSnapshot(directory, name.slice(0, -5), projectId, projectKey));
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.snapshotId.localeCompare(a.snapshotId));
}
async function remember(directory: string, entry: ProjectMemoryEntry): Promise<void> {
  const memory = await checkedDirectory(join(directory, "memory"), true);
  const id = randomUUID();
  const text = JSON.stringify(MemorySchema.parse(entry), null, 2);
  await writeFile(join(memory, `${id}.json`), text, { flag: "wx" });
  await writeFile(join(memory, `${id}.sha256`), sha256(text), { flag: "wx" });
}
export async function snapshotDocuments(
  vaultRoot: string, projectRoot: string, projectId: string, names: string[],
): Promise<DocumentSnapshot> {
  if (names.length < 1 || names.length > 100 || new Set(names).size !== names.length) throw new Error("VAULT_LIMIT_EXCEEDED");
  const { actualRoot, directory, projectKey } = await projectDirectory(vaultRoot, projectRoot, projectId);
  const previous = await listDocumentSnapshots(vaultRoot, projectRoot, projectId);
  // 先校验全部路径与内容，再写入；不扫描目录，也不读取 .env/配置/密钥文件。
  const contents: { path: string; data: Buffer }[] = [];
  let bytes = 0;
  for (const name of names) {
    const file = await insideDocument(actualRoot, name);
    const data = await readFile(file);
    if (data.byteLength > 1_000_000) throw new Error("VAULT_LIMIT_EXCEEDED");
    bytes += data.byteLength;
    if (bytes > 8_000_000) throw new Error("VAULT_LIMIT_EXCEEDED");
    const text = data.toString("utf8");
    if (data.includes(0) || /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|client[_-]?secret|password|authorization)\s*[:=]\s*["']?[A-Za-z0-9_/-]{12,}|\b(?:sk|ghp|gho)-?[A-Za-z0-9]{24,}/i.test(text)) {
      throw new Error("VAULT_SENSITIVE_CONTENT");
    }
    contents.push({ path: name, data });
  }
  const objects = await checkedDirectory(join(directory, "objects"), true);
  const snapshots = await checkedDirectory(join(directory, "snapshots"), true);
  const manifest: DocumentSnapshot = {
    version: "0.1", tool: "PlayRaanger", projectId, projectKey, snapshotId: `snapshot-${randomUUID()}`,
    createdAt: new Date().toISOString(), parentId: previous[0]?.snapshotId ?? null, files: [],
  };
  for (const { path, data } of contents) {
    const digest = sha256(data);
    const object = join(objects, digest);
    try { await writeFile(object, data, { flag: "wx" }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if ((await lstat(object)).isSymbolicLink() || sha256(await readFile(object)) !== digest) throw new Error("VAULT_INTEGRITY_FAILED");
    }
    manifest.files.push({ path, sha256: digest, bytes: data.length });
  }
  const text = JSON.stringify(ManifestSchema.parse(manifest), null, 2);
  await writeFile(join(snapshots, `${manifest.snapshotId}.json`), text, { flag: "wx" });
  await writeFile(join(snapshots, `${manifest.snapshotId}.sha256`), sha256(text), { flag: "wx" });
  await remember(directory, { version: "0.1", projectId, projectKey, type: "document-snapshot",
    evidenceId: manifest.snapshotId, recordedAt: manifest.createdAt, facts: { files: manifest.files.length },
    source: "tool-observed", modelTraining: false });
  return manifest;
}
export async function restoreDocumentCopy(
  vaultRoot: string, projectRoot: string, projectId: string, snapshotId: string,
): Promise<{ directory: string; files: number; originalProjectWritten: false }> {
  const { directory, projectKey } = await projectDirectory(vaultRoot, projectRoot, projectId);
  const snapshot = await readSnapshot(directory, snapshotId, projectId, projectKey);
  const objects = await checkedDirectory(join(directory, "objects"));
  const contents: { name: string; data: Buffer }[] = [];
  for (const file of snapshot.files) {
    const object = join(objects, file.sha256);
    const info = await lstat(object);
    if (info.isSymbolicLink() || !info.isFile() || info.size !== file.bytes) throw new Error("VAULT_INTEGRITY_FAILED");
    const data = await readFile(object);
    if (sha256(data) !== file.sha256) throw new Error("VAULT_INTEGRITY_FAILED");
    contents.push({ name: safeDocumentPath(file.path), data });
  }
  const exports = await checkedDirectory(join(directory, "restores"), true);
  const output = await checkedDirectory(join(exports, `restore-${randomUUID()}`), true);
  for (const { name, data } of contents) {
    let parent = output;
    for (const part of name.split("/").slice(0, -1)) parent = await checkedDirectory(join(parent, part), true);
    await writeFile(join(parent, basename(name)), data, { flag: "wx" });
  }
  await remember(directory, { version: "0.1", projectId, projectKey, type: "restore-copy",
    evidenceId: snapshotId, recordedAt: new Date().toISOString(), facts: { files: contents.length },
    source: "tool-observed", modelTraining: false });
  return { directory: output, files: contents.length, originalProjectWritten: false };
}
export async function readProjectMemory(vaultRoot: string, projectRoot: string, projectId: string): Promise<unknown[]> {
  const { directory, projectKey } = await projectDirectory(vaultRoot, projectRoot, projectId);
  const memory = await checkedDirectory(join(directory, "memory"), true);
  const entries = (await readdir(memory)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).slice(0, 1000);
  const result: ProjectMemoryEntry[] = [];
  for (const name of entries) {
    const file = join(memory, name);
    const info = await lstat(file);
    if (info.isSymbolicLink() || info.size > 16384) throw new Error("VAULT_UNSAFE_PATH");
    const text = await readFile(file, "utf8");
    const checksum = join(memory, name.replace(/\.json$/, ".sha256"));
    if ((await lstat(checksum)).isSymbolicLink() || (await readFile(checksum, "utf8")).trim() !== sha256(text)) {
      throw new Error("VAULT_INTEGRITY_FAILED");
    }
    const value = MemorySchema.parse(JSON.parse(text));
    if (value.projectId !== projectId || value.projectKey !== projectKey || value.source !== "tool-observed") throw new Error("VAULT_PROJECT_MISMATCH");
    result.push(value);
  }
  return result.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}
export async function rememberPatrol(
  vaultRoot: string, projectRoot: string, projectId: string, evidenceId: string, raw: PatrolResult,
): Promise<void> {
  const result = PatrolResultSchema.parse(raw);
  if (result.targetId !== projectId || !/^patrol-[a-f0-9-]{36}$/.test(evidenceId)) throw new Error("VAULT_PROJECT_MISMATCH");
  const { directory, projectKey } = await projectDirectory(vaultRoot, projectRoot, projectId);
  await remember(directory, { version: "0.1", projectId, projectKey, type: "patrol-result",
    evidenceId, recordedAt: new Date().toISOString(),
    facts: { findings: result.findings.length, status: result.status },
    source: "tool-observed", modelTraining: false });
}
