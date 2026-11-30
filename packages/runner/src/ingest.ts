import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot } from "./paths.ts";

/**
 * 日志摄入 / Scout 最小版（T2.1 / D8，2026-11-10）。
 *
 * 输出的是「事件 id + 顺序」的时间线，**不存原始全文**（契约 §2 的三个"不存"）。
 * 三次压缩：① 结构化标记归一化；② 连续同类合并为 repeat；③ 原文截断 + 路径脱敏。
 */

export interface ConsoleLike {
  type: string;
  text: string;
  location?: string;
}

export interface TimelineEvent {
  seq: number;
  id: string;
  severity: "info" | "warn" | "error";
  repeat: number;
  /** 脱敏 + 截断后的摘要，不是原始日志。 */
  note: string;
}

/** 结构化标记表：先匹配先赢；顺序按"信息密度"从高到低。 */
const MARKERS: [RegExp, string, TimelineEvent["severity"]][] = [
  [/^REGEX_TOKEN_OK\b/, "regex.token.ok", "info"],
  [/^REGEX_SEQUENCE_VALID\b/, "regex.sequence.valid", "info"],
  [/^REGEX_GATE_PASS\b/, "regex.gate.pass", "info"],
  [/^REGEX_FAIL\b/, "regex.fail", "error"],
  [/^CHECKPOINT_ACTIVATED\b/, "checkpoint.activated", "info"],
  [/^LEVEL_RESTART\b/, "level.restart", "info"],
  [/^PLAYRANGER_BRIDGE_READY\b/, "bridge.ready", "info"],
  [/^AUDIO_LISTENER_ADDED\b/, "audio.listener", "info"],
  [/^SKYBOX_APPLIED\b/, "skybox.applied", "info"],
  [/^ATMOSPHERE_APPLIED\b/, "atmosphere.applied", "info"],
  [/^RULE_PROFILE_APPLIED\b/, "rules.applied", "info"],
  [/^PLAYER_MECH_RIG\b/, "player.mech.rig", "info"],
  [/^PLAYER_MODEL_/, "player.model", "info"],
  [/^KNOWLEDGE_DB_LOADED\b/, "knowledge.loaded", "info"],
  [/^Trying to get length of sound/, "audio.not-loaded", "warn"],
  [/^Failed to load resource: the server responded with a status of (\d{3})/, "resource.http-error", "error"],
  [/^WebGL: INVALID_ENUM/, "webgl.invalid-enum", "warn"],
  [/^ERROR: Shader/, "shader.error", "error"],
  [/shader is not supported on this GPU/, "shader.unsupported", "error"],
  [/^Audio context resumed/, "audio.context", "info"],
  [/^Initialize engine version/, "engine.version", "info"],
  [/^Loading player data/, "engine.player-data", "info"],
  [/^CreateRealGfxDevice/, "engine.gfx", "info"],
  [/^Creating WebGL/, "engine.webgl", "info"],
  [/^Renderer:|^Vendor:|^Version:|^GLES:|^GPUInfo:/, "engine.gpu", "info"],
  [/^EXT_|texture_compression|^GL_|^GLX_/, "engine.extensions", "info"],
  [/^\[PhysX\]/, "engine.physx", "info"],
  [/^UnloadTime/, "engine.unload", "info"],
  [/^InitScreenManager/, "engine.init", "info"],
  [/^Input Manager initialize/, "engine.input", "info"],
  [/^\[TuanjieCache\]/, "engine.cache", "info"],
  [/^\[Memory\]/, "engine.memory", "info"],
  [/^memorysetup-|^\s*"/, "engine.memorysetup", "info"],
  [/^\[[A-Za-z][\w.-]*\]/, "engine.tagged", "info"],
];

export function extractEventId(message: ConsoleLike): { id: string; severity: TimelineEvent["severity"] } {
  for (const [pattern, id, severity] of MARKERS) {
    if (pattern.test(message.text)) return { id, severity };
  }
  if (message.type === "error") return { id: "console.error", severity: "error" };
  if (message.type === "warning") return { id: "console.warning", severity: "warn" };
  return { id: "console.log", severity: "info" };
}

const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\\\\)[^\s"']+/g;

export function sanitizeNote(text: string, maxLength = 120): string {
  const masked = text
    .replace(ABSOLUTE_PATH, "<path>")
    .replace(/Bearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/\s+/g, " ")
    .trim();
  return masked.length > maxLength ? `${masked.slice(0, maxLength - 1)}…` : masked;
}

/** 原始消息 → 时间线（归一化 + 连续同类合并）。 */
export function buildTimeline(messages: readonly ConsoleLike[]): TimelineEvent[] {
  const timeline: TimelineEvent[] = [];
  for (const message of messages) {
    const { id, severity } = extractEventId(message);
    const last = timeline[timeline.length - 1];
    if (last && last.id === id && last.severity === severity) {
      last.repeat += 1;
      continue;
    }
    timeline.push({
      seq: timeline.length, id, severity, repeat: 1,
      note: sanitizeNote(message.text),
    });
  }
  return timeline;
}

export interface IngestSummary {
  rawMessages: number;
  events: number;
  uniqueIds: number;
  /** 1 - events/rawMessages：0.8 = 条目数减少 80%。 */
  compressionRatio: number;
  rawChars: number;
  noteChars: number;
  errors: number;
  warnings: number;
}

export function summarizeIngest(messages: readonly ConsoleLike[], timeline: readonly TimelineEvent[]): IngestSummary {
  const uniqueIds = new Set(timeline.map(item => item.id)).size;
  const rawChars = messages.reduce((total, message) => total + message.text.length, 0);
  const noteChars = timeline.reduce((total, item) => total + item.note.length, 0);
  return {
    rawMessages: messages.length,
    events: timeline.length,
    uniqueIds,
    compressionRatio: messages.length === 0 ? 0 : Math.round((1 - timeline.length / messages.length) * 1000) / 1000,
    rawChars,
    noteChars,
    errors: timeline.filter(item => item.severity === "error").length,
    warnings: timeline.filter(item => item.severity === "warn").length,
  };
}

export interface IngestResult {
  directory: string;
  source: string;
  summary: IngestSummary;
  firstEvents: string[];
}

export async function runIngest(sourcePath: string, root: string, runsDir?: string): Promise<IngestResult> {
  const raw = await readFile(sourcePath, "utf8");
  let messages: ConsoleLike[];
  let kind: "artifact" | "log";
  try {
    const parsed = JSON.parse(raw) as { diagnostics?: { console?: ConsoleLike[] } };
    if (parsed.diagnostics?.console) {
      messages = parsed.diagnostics.console;
      kind = "artifact";
    } else {
      messages = raw.split(/\r?\n/).filter(line => line.trim() !== "").map(text => ({ type: "log", text }));
      kind = "log";
    }
  } catch {
    messages = raw.split(/\r?\n/).filter(line => line.trim() !== "").map(text => ({ type: "log", text }));
    kind = "log";
  }
  if (messages.length === 0) throw new Error("INGEST_EMPTY_INPUT");

  const timeline = buildTimeline(messages);
  const summary = summarizeIngest(messages, timeline);
  const directory = join(runsRoot(root, runsDir), `ingest-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "signal.json"), JSON.stringify({
    version: "0.1",
    kind,
    source: sourcePath,
    summary,
    timeline,
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Ingest",
    "",
    `- source: ${sourcePath}`,
    `- raw messages: ${summary.rawMessages} → events: **${summary.events}**（unique ids: ${summary.uniqueIds}）`,
    `- 压缩比（条目数减少）: **${(summary.compressionRatio * 100).toFixed(1)}%**`,
    `- 摘要字符: ${summary.noteChars} / 原始字符: ${summary.rawChars}`,
    `- errors: ${summary.errors}, warnings: ${summary.warnings}`,
    "",
    "## 判据",
    "",
    "- 只保留事件 id + 顺序 + 脱敏摘要；**不存原始全文**。",
    "- 连续同类合并为 `repeat`；路径与 Bearer 一律脱敏。",
    "- errors/warnings 计数基于事件（不是原始消息），去掉了重复刷屏的误导。",
  ].join("\n"));

  return {
    directory,
    source: sourcePath,
    summary,
    firstEvents: timeline.slice(0, 5).map(item => `${item.id}${item.repeat > 1 ? ` x${item.repeat}` : ""}`),
  };
}
