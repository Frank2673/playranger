import { createHash, randomUUID } from "node:crypto";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical } from "../../protocol/src/index.ts";

export const CURSOR_FILE = "cursor.json";
export const REQUEST_FILE = "request.json";
export const SUBMITTED_FILE = "submitted.jsonl";
export const COMMITTED_FILE = "committed.jsonl";

export type CursorStatus = "running" | "completed" | "cancelled" | "failed";

/** 恢复的权威游标；submitted/committed 只是审计流水。 */
export interface SessionCursor {
  sessionId: string;
  lastActionId: string | null;
  lastStateId: string | null;
  actions: number;
  modelCalls: number;
  recoveries: number;
  startedAt: string;
  elapsedMs: number;
  round: number;
  attemptId: number;
  status: CursorStatus;
}

/** 启动参数与真实 provider 的落盘快照，供恢复时复用，不重置预算。 */
export interface SessionRequestRecord {
  request: {
    gameId: "grid-fixture" | "grid-maze";
    targetKind: "test-fixture";
    provider: "baseline" | "model";
    scenario: "normal" | "duplicate-reward" | "blocked-route";
    maxActions: number;
    maxModelCalls: number;
    maxMs: number;
    strategyRecovery: boolean;
  };
  provider: { mode: string; model: string };
}

export interface SessionLineMeta {
  sequence: number;
  sessionId: string;
  round: number;
  attemptId: number;
  sha256: string;
}

export interface ParsedLine<T = Record<string, unknown>> {
  data: T;
  meta: SessionLineMeta | null;
  legacy: boolean;
}

export interface ParsedJsonl<T = Record<string, unknown>> {
  rows: ParsedLine<T>[];
  lastSha: string | null;
  /** 尾行解析失败：只视为未确认，不猜内容。 */
  unconfirmedTail: boolean;
  /** 完整行但哈希链断裂：不是误读，是篡改/错位，恢复必须拒绝。 */
  chainBroken: boolean;
  hasLegacy: boolean;
}

const META_KEYS = ["sequence", "sessionId", "round", "attemptId", "sha256"] as const;

export const sha256Text = (text: string): string => createHash("sha256").update(text).digest("hex");

const lineHash = (data: unknown, previous: string | null): string =>
  sha256Text(canonical({ previous, data }));

export async function readJsonBounded<T = unknown>(path: string, limit = 2_000_000): Promise<T> {
  const { stat } = await import("node:fs/promises");
  const info = await stat(path);
  if (info.size > limit) throw new Error("SESSION_FILE_TOO_LARGE");
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** 有界读取纯文本（JSONL）；不做 JSON.parse——JSONL 不是单个 JSON 字符串。 */
export async function readTextBounded(path: string, limit = 8_000_000): Promise<string> {
  const { stat } = await import("node:fs/promises");
  const info = await stat(path);
  if (info.size > limit) throw new Error("SESSION_FILE_TOO_LARGE");
  return readFile(path, "utf8");
}

/** 临时文件 + rename：避免进程被硬杀时留下半个 JSON。 */
export async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), { flag: "wx" });
  await rename(temp, path);
}

export async function readCursor(directory: string): Promise<SessionCursor | null> {
  try {
    const raw = await readJsonBounded<SessionCursor>(join(directory, CURSOR_FILE), 262_144);
    return raw && typeof raw.sessionId === "string" && typeof raw.attemptId === "number" ? raw : null;
  } catch {
    return null;
  }
}

export async function readRequestRecord(directory: string): Promise<SessionRequestRecord | null> {
  try {
    const raw = await readJsonBounded<SessionRequestRecord>(join(directory, REQUEST_FILE), 262_144);
    return raw && raw.request && raw.provider ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 逐行解析 JSONL。带 meta 的行做 sha256 链校验；旧行（无 meta）只用于只读兼容。
 * 尾行解析失败或链断裂不抛错，只标 unconfirmedTail —— 不猜半行内容。
 */
export async function parseSessionJsonl<T = Record<string, unknown>>(
  path: string,
): Promise<ParsedJsonl<T>> {
  const rows: ParsedLine<T>[] = [];
  let lastSha: string | null = null;
  let unconfirmedTail = false;
  let chainBroken = false;
  let hasLegacy = false;
  let text: string;
  try {
    text = await readTextBounded(path, 8_000_000);
  } catch {
    return { rows, lastSha, unconfirmedTail, chainBroken, hasLegacy };
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_LINE");
      parsed = value as Record<string, unknown>;
    } catch {
      unconfirmedTail = true;
      break;
    }
    const hasMeta = META_KEYS.every(key => key in parsed);
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!(META_KEYS as readonly string[]).includes(key)) data[key] = value;
    }
    if (!hasMeta) {
      hasLegacy = true;
      rows.push({ data: data as T, meta: null, legacy: true });
      continue;
    }
    const expected = sha256Text(canonical({ previous: lastSha, data }));
    if (parsed.sha256 !== expected) {
      chainBroken = true;
      break;
    }
    const meta: SessionLineMeta = {
      sequence: Number(parsed.sequence), sessionId: String(parsed.sessionId),
      round: Number(parsed.round), attemptId: Number(parsed.attemptId), sha256: String(parsed.sha256),
    };
    rows.push({ data: data as T, meta, legacy: false });
    lastSha = meta.sha256;
  }
  return { rows, lastSha, unconfirmedTail, chainBroken, hasLegacy };
}

/** 追加一行带 sequence + 前一行哈希的审计记录。 */
export async function appendSessionLine(
  path: string, data: Record<string, unknown>, meta: Omit<SessionLineMeta, "sequence" | "sha256">,
): Promise<SessionLineMeta> {
  const existing = await parseSessionJsonl(path);
  const sequence = existing.rows.length + 1;
  const sha256 = lineHash(data, existing.lastSha);
  const line: Record<string, unknown> = { ...data, ...meta, sequence, sha256 };
  await appendFile(path, `${JSON.stringify(line)}\n`);
  return { ...meta, sequence, sha256 };
}
