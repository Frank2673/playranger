import { createHash } from "node:crypto";
import {
  MemoryRecordSchema, SceneReadingSchema, StateAbstractionSchema, VisualActionSchema,
  type MemoryRecord, type SceneReading, type StateAbstraction, type VisualAction,
} from "../../../protocol/src/visual-agent.ts";

const REDACTED = "[REDACTED]";
const sensitiveKey = /password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|cookie|session[_-]?id/i;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key =>
      `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function redactText(value: string): string {
  return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, REDACTED)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, REDACTED)
    .replace(/\b[A-Za-z0-9]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|cookie|session[_-]?id)[A-Za-z0-9]*\b\s*["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{6,}\b/g, REDACTED)
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>]+/g, "[REDACTED_PATH]")
    .replace(/\\\\[^\s"'<>]+/g, "[REDACTED_PATH]")
    .replace(/\/(?:[^/\s"'<>]+\/)+[^/\s"'<>]+/g, "[REDACTED_PATH]");
}

/** Keep JSON metadata only; binary payloads and executable values are rejected. */
function sanitizeMetadata(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return typeof value === "string" ? redactText(value) : value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || value === null) throw new Error("VISUAL_MEMORY_METADATA_INVALID");
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new Error("VISUAL_MEMORY_BINARY_OR_NON_METADATA_DATA");
  }
  if (seen.has(value)) throw new Error("VISUAL_MEMORY_METADATA_CYCLE");
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => item === undefined ? null : sanitizeMetadata(item, seen));
    const entries: [string, unknown][] = [];
    for (const [rawKey, item] of Object.entries(value)) {
      if (item === undefined) continue;
      const key = redactText(rawKey);
      entries.push([key, sensitiveKey.test(rawKey) || sensitiveKey.test(key)
        ? REDACTED : sanitizeMetadata(item, seen)]);
    }
    return Object.fromEntries(entries);
  } finally {
    seen.delete(value);
  }
}

function copyRecord(record: MemoryRecord): MemoryRecord {
  return MemoryRecordSchema.parse({
    ...record, summary: redactText(record.summary),
    data: sanitizeMetadata(record.data) as Record<string, unknown>,
  });
}

function capacity(value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new Error("VISUAL_MEMORY_LIMIT_INVALID");
  return value;
}

/** Bounded, metadata-only memory. Evicted short-term records move to long-term memory. */
export class VisualMemory {
  private readonly shortTermLimit: number;
  private readonly longTermLimit: number;
  private shortTerm: MemoryRecord[] = [];
  private longTerm: MemoryRecord[] = [];

  constructor(options: { shortTermLimit?: number; longTermLimit?: number } = {}) {
    this.shortTermLimit = capacity(options.shortTermLimit ?? 64);
    this.longTermLimit = capacity(options.longTermLimit ?? 32);
  }

  record(input: Omit<MemoryRecord, "id"> & { id?: string }): MemoryRecord {
    const { id, ...metadata } = input;
    const record = MemoryRecordSchema.parse({
      ...metadata,
      id: id ?? `mem-${digest({
        kind: metadata.kind, atMs: metadata.atMs, frameId: metadata.frameId,
        summary: redactText(metadata.summary), data: sanitizeMetadata(metadata.data),
      })}`,
      summary: redactText(metadata.summary),
      data: sanitizeMetadata(metadata.data),
    });
    // Identical content deliberately has the same ID; recording it again is idempotent.
    this.shortTerm = this.shortTerm.filter(item => item.id !== record.id);
    this.longTerm = this.longTerm.filter(item => item.id !== record.id);
    this.shortTerm.push(copyRecord(record));
    while (this.shortTerm.length > this.shortTermLimit) {
      const evicted = this.shortTerm.shift()!;
      this.longTerm.push(evicted);
      if (this.longTerm.length > this.longTermLimit) this.longTerm.shift();
    }
    return copyRecord(record);
  }

  recent(kind?: MemoryRecord["kind"], limit: number = this.shortTermLimit): MemoryRecord[] {
    capacity(limit);
    return this.export().reverse().filter(record => kind === undefined || record.kind === kind).slice(0, limit);
  }

  summarize(): MemoryRecord {
    const records = this.export();
    if (records.length === 0) {
      return MemoryRecordSchema.parse({
        id: "mem-empty-summary", kind: "summary", atMs: 0, frameId: null,
        summary: "Visual memory: 0 records.", data: { count: 0, byKind: {} },
      });
    }
    const byKind: Record<string, number> = {};
    for (const record of records) byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
    const counts = Object.entries(byKind).sort(([left], [right]) => left.localeCompare(right))
      .map(([kind, count]) => `${kind}=${count}`).join(", ");
    const latest = records.slice(-3).map(record => redactText(record.summary)).join(" | ");
    return MemoryRecordSchema.parse({
      id: `mem-summary-${digest(records)}`, kind: "summary", atMs: records.at(-1)!.atMs, frameId: null,
      summary: redactText(`Visual memory: ${records.length} records (${counts}). Latest: ${latest}`).slice(0, 1000),
      data: { count: records.length, byKind },
    });
  }

  export(): MemoryRecord[] {
    return [...this.longTerm, ...this.shortTerm].map(copyRecord);
  }

  restore(records: readonly MemoryRecord[]): void {
    this.shortTerm = [];
    this.longTerm = [];
    for (const record of records) this.record(record);
  }
}

function known(value: unknown): string {
  return value === null ? "unknown" : String(value);
}

/** Abstract only salient visual facts; frame bytes, bindings, and OCR controls never enter the hash. */
export class StateAbstractor {
  abstract(reading: SceneReading, branchId: string): StateAbstraction {
    const scene = SceneReadingSchema.parse(reading);
    const sceneId = redactText(scene.sceneId);
    const anomalies = [...new Set(scene.anomalies.map(redactText))].sort();
    const facts = {
      sceneId, player: scene.player === null ? null : { x: scene.player.x, y: scene.player.y },
      tick: scene.tick, coins: scene.coins, hasKey: scene.hasKey, anomalies,
    };
    const player = scene.player === null ? "unknown" : `(${scene.player.x},${scene.player.y})`;
    const summary = `Scene ${sceneId} (branch ${redactText(branchId)}), ready=${scene.ready}; `
      + `player=${player}; tick=${known(scene.tick)}; coins=${known(scene.coins)}; hasKey=${known(scene.hasKey)}; `
      + `anomalies=${anomalies.length === 0 ? "none observed" : anomalies.join(", ")}.`;
    return StateAbstractionSchema.parse({
      fingerprint: digest(facts), sceneId, branchId: redactText(branchId),
      summary: redactText(summary).slice(0, 600), facts, loopRisk: "none",
    });
  }
}

interface LoopEntry {
  fingerprint: string;
  stateFingerprint: string;
  repeats: number;
  noProgress: number;
}

/** Detect consecutive repeated action/state pairs and unchanged salient states. */
export class LoopDetector {
  private readonly history: LoopEntry[] = [];

  record(action: VisualAction, reading: SceneReading): {
    risk: "none" | "watch" | "high"; reason: string; fingerprint: string;
  } {
    const validAction = VisualActionSchema.parse(action);
    const state = new StateAbstractor().abstract(reading, "loop-detection");
    const progress = {
      sceneId: state.facts.sceneId, player: state.facts.player, coins: state.facts.coins,
      hasKey: state.facts.hasKey, anomalies: state.facts.anomalies,
    };
    const fingerprint = digest({ action: validAction, state: progress });
    const stateFingerprint = digest(progress);
    const previous = this.history.at(-1);
    const repeats = previous?.fingerprint === fingerprint ? previous.repeats + 1 : 1;
    const noProgress = previous?.stateFingerprint === stateFingerprint ? previous.noProgress + 1 : 1;
    this.history.push({ fingerprint, stateFingerprint, repeats, noProgress });
    if (this.history.length > 64) this.history.shift();

    const risk = repeats >= 4 || noProgress >= 4 ? "high" : repeats >= 2 || noProgress >= 2 ? "watch" : "none";
    const reason = repeats >= 2
      ? `Identical action and salient state repeated ${repeats} times; frame and tick changes ignored.`
      : noProgress >= 2
        ? `No meaningful progress across ${noProgress} actions; frame and tick changes ignored.`
        : "No repeated action or stalled salient state detected.";
    return { risk, reason, fingerprint };
  }
}
