import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  MemoryRecordSchema, SceneReadingSchema, StateAbstractionSchema,
  type MemoryRecord, type SceneReading, type VisualAction,
} from "../packages/protocol/src/visual-agent.ts";
import { LoopDetector, StateAbstractor, VisualMemory } from "../packages/runner/src/visual-agent/memory.ts";

function reading(overrides: Partial<SceneReading> = {}): SceneReading {
  return {
    sceneId: "grid-lab", binding: "grid-lab-browser", frameId: "frame-1", capturedAtMs: 1000,
    ready: true, confidence: .95, player: { x: 1, y: 3 }, tick: 0, coins: 0, hasKey: false,
    controls: { interact: { x: 800, y: 700 } }, fixture: "normal", anomalies: [], ...overrides,
  };
}

const right: VisualAction = { kind: "key", key: "ArrowRight", durationMs: 80 };

function memoryInput(index: number, overrides: Partial<Omit<MemoryRecord, "id">> = {}) {
  return {
    kind: "action" as const, atMs: index, frameId: null, summary: `action ${index}`, data: {}, ...overrides,
  };
}

describe("VisualMemory", () => {
  test("bounds short-term and long-term history while retaining newest records", () => {
    const memory = new VisualMemory({ shortTermLimit: 2, longTermLimit: 2 });
    for (let index = 0; index < 6; index += 1) memory.record(memoryInput(index));

    expect(memory.recent(undefined, 10).map(record => record.summary)).toEqual([
      "action 5", "action 4", "action 3", "action 2",
    ]);
    expect(memory.export().map(record => record.summary)).toEqual([
      "action 2", "action 3", "action 4", "action 5",
    ]);
    expect(memory.recent("action", 2).map(record => record.summary)).toEqual(["action 5", "action 4"]);
    expect(memory.recent("failure")).toEqual([]);
  });

  test("uses the default 64 short-term and 32 long-term capacities", () => {
    const memory = new VisualMemory();
    for (let index = 0; index < 100; index += 1) memory.record(memoryInput(index));

    expect(memory.recent(undefined, 100)).toHaveLength(96);
    expect(memory.export()[0]?.summary).toBe("action 4");
    expect(memory.recent(undefined, 100).at(-1)?.summary).toBe("action 4");
    expect(memory.recent()).toHaveLength(64);
  });

  test("derives stable IDs from sanitized record content and preserves explicit IDs", () => {
    const first = new VisualMemory();
    const second = new VisualMemory();
    const input = memoryInput(7, { summary: "opened chest", data: { coins: 15 } });

    expect(first.record(input).id).toBe(second.record(input).id);
    expect(first.record(input).id).toMatch(/^mem-[a-f0-9]{64}$/);
    expect(first.record({ ...input, id: "milestone-chest" }).id).toBe("milestone-chest");
    expect(first.export()).toHaveLength(2);
  });

  test("restores bounded records in order and returns defensive copies", () => {
    const source = new VisualMemory({ shortTermLimit: 2, longTermLimit: 1 });
    source.record(memoryInput(1, { data: { nested: { value: 1 } } }));
    source.record(memoryInput(2));
    source.record(memoryInput(3));
    const exported = source.export();
    const restored = new VisualMemory({ shortTermLimit: 2, longTermLimit: 1 });
    restored.restore(exported);

    expect(restored.export()).toEqual(exported);
    exported[0]!.summary = "mutated";
    (exported[0]!.data as { nested: { value: number } }).nested.value = 99;
    expect(source.export()[0]?.summary).toBe("action 1");
    expect(source.export()[0]?.data).toEqual({ nested: { value: 1 } });
    restored.restore([]);
    expect(restored.export()).toEqual([]);
    expect(restored.summarize().summary).toBe("Visual memory: 0 records.");
  });

  test("stores protocol-valid metadata and rejects PNG bytes", () => {
    const memory = new VisualMemory();
    const record = memory.record(memoryInput(1, { frameId: "frame-1", data: { coins: 2 } }));
    expect(MemoryRecordSchema.parse(record)).toEqual(record);
    expect(() => memory.record(memoryInput(2, { data: { png: new Uint8Array([1, 2, 3]) } })))
      .toThrow(/binary|bytes/i);
  });

  test("redacts absolute paths and credential-like strings from stored and generated summaries", () => {
    const memory = new VisualMemory();
    memory.record(memoryInput(1, {
      summary: "failed at C:\\Users\\alice\\game\\save.json api_key=sk-live-private123 accessToken=Bearer summary-secret password=\"multi word secret\"",
      data: {
        diagnostic: "see /home/alice/project/save.json",
        password: "hunter2",
        apiKey: "camel-case-secret",
        nested: { authorization: "Bearer top-secret", accessToken: "another-secret" },
      },
    }));

    const stored = memory.export()[0]!;
    expect(stored.summary).not.toContain("C:\\Users");
    expect(stored.summary).not.toContain("sk-live-private123");
    expect(stored.summary).toContain("[REDACTED");
    expect(stored.data.diagnostic).not.toContain("/home/alice");
    expect(stored.data.password).toBe("[REDACTED]");
    expect(stored.data.apiKey).toBe("[REDACTED]");
    expect(stored.data.nested).toEqual({ authorization: "[REDACTED]", accessToken: "[REDACTED]" });
    const summary = memory.summarize();
    expect(MemoryRecordSchema.parse(summary)).toEqual(summary);
    expect(summary.summary).not.toMatch(/C:\\Users|\/home\/alice|sk-live-private123|hunter2|top-secret|summary-secret|multi word secret/);
    expect(summary.summary).toContain("[REDACTED");
  });
});

describe("StateAbstractor", () => {
  test("hashes canonical salient facts independently of frame IDs and capture metadata", () => {
    const abstractor = new StateAbstractor();
    const first = abstractor.abstract(reading(), "route-a");
    const second = abstractor.abstract(reading({
      frameId: "frame-999", capturedAtMs: 9000, binding: "another-binding", confidence: .2,
      controls: {}, fixture: "blocked-route",
    }), "route-a");
    const canonicalFacts = '{"anomalies":[],"coins":0,"hasKey":false,"player":{"x":1,"y":3},"sceneId":"grid-lab","tick":0}';
    const expectedHash = createHash("sha256").update(canonicalFacts).digest("hex");

    expect(first.fingerprint).toBe(expectedHash);
    expect(second.fingerprint).toBe(expectedHash);
    expect(first.facts).toEqual({
      sceneId: "grid-lab", player: { x: 1, y: 3 }, tick: 0, coins: 0, hasKey: false, anomalies: [],
    });
    expect(StateAbstractionSchema.parse(first)).toEqual(first);
  });

  test("states unknown facts honestly and canonicalizes anomaly ordering", () => {
    const abstractor = new StateAbstractor();
    const unknown = abstractor.abstract(reading({
      ready: false, player: null, tick: null, coins: null, hasKey: null,
    }), "route-b");
    expect(unknown.facts).toMatchObject({ player: null, tick: null, coins: null, hasKey: null });
    expect(unknown.summary).toContain("ready=false");
    for (const fact of ["player", "tick", "coins", "hasKey"]) expect(unknown.summary).toContain(`${fact}=unknown`);

    const first = abstractor.abstract(reading({ anomalies: ["target lost", "no progress"] }), "route-a");
    const second = abstractor.abstract(reading({ anomalies: ["no progress", "target lost"] }), "route-b");
    expect(first.fingerprint).toBe(second.fingerprint);
  });
});

describe("LoopDetector", () => {
  test("detects repeated action and abstracted state despite frame and tick changes", () => {
    const detector = new LoopDetector();
    expect(detector.record(right, reading())).toMatchObject({ risk: "none" });
    expect(detector.record(right, reading({ frameId: "frame-2", tick: 1 })).risk).toBe("watch");
    expect(detector.record(right, reading({ frameId: "frame-3", tick: 2 })).risk).toBe("watch");
    const high = detector.record(right, reading({ frameId: "frame-4", tick: 3 }));
    expect(high.risk).toBe("high");
    expect(high.reason).toMatch(/identical action/i);
    expect(high.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  test("detects no-progress sequences even when actions vary", () => {
    const detector = new LoopDetector();
    detector.record(right, reading({ tick: 0 }));
    detector.record({ kind: "key", key: "ArrowLeft", durationMs: 80 }, reading({ tick: 1 }));
    expect(detector.record({ kind: "key", key: "ArrowUp", durationMs: 80 }, reading({ tick: 2 })).risk).toBe("watch");
    const result = detector.record({ kind: "key", key: "Space", durationMs: 80 }, reading({ tick: 3 }));
    expect(result.risk).toBe("high");
    expect(result.reason).toMatch(/no meaningful progress/i);
  });

  test("recovers after meaningful progress and does not confuse unknown with no progress", () => {
    const detector = new LoopDetector();
    for (let tick = 0; tick < 5; tick += 1) detector.record(right, reading({ tick }));
    expect(detector.record(right, reading({ tick: 5 })).risk).toBe("high");

    expect(detector.record(right, reading({ tick: 6, coins: 1 })).risk).toBe("none");
    expect(detector.record(right, reading({ tick: 7, coins: 1 })).risk).toBe("watch");
    expect(detector.record(right, reading({ tick: 8, coins: 1, player: { x: 2, y: 3 } })).risk).toBe("none");
  });

  test("keeps detection responsive after bounded history turnover", () => {
    const detector = new LoopDetector();
    for (let index = 0; index < 200; index += 1) {
      detector.record(right, reading({ tick: index, player: { x: index, y: 3 } }));
    }
    expect(detector.record(right, reading({ tick: 200, player: { x: 200, y: 3 } })).risk).toBe("none");
    expect(detector.record(right, reading({ tick: 201, player: { x: 200, y: 3 } })).risk).toBe("watch");
  });
});
