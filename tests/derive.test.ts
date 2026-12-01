import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { candidatesFromTimeline, runDerive } from "../packages/runner/src/derive.ts";
import type { TimelineEvent } from "../packages/runner/src/ingest.ts";

const event = (seq: number, id: string, severity: TimelineEvent["severity"], repeat = 1): TimelineEvent => ({
  seq, id, severity, repeat, note: `${id} note`,
});

describe("信号派生（T2.1 / D9）", () => {
  test("404 事件 → blocking 断言 + 资源修复提示", () => {
    const [candidate] = candidatesFromTimeline([event(0, "resource.http-error", "error")]);
    expect(candidate?.ruleId).toBe("webgl.no_http_errors");
    expect(candidate?.severity).toBe("blocking");
    expect(candidate?.expression).toEqual({ kind: "count_lte", eventId: "resource.http-error", max: 0 });
    expect(candidate?.action.kind).toBe("add-or-remove-resource");
  });

  test("音频未加载 → blocking + await-clip-load", () => {
    const [candidate] = candidatesFromTimeline([event(0, "audio.not-loaded", "warn")]);
    expect(candidate?.ruleId).toBe("audio.no_unloaded_clips");
    expect(candidate?.action.kind).toBe("await-clip-load");
  });

  test("WebGL 枚举警告 → advisory（不误判成阻断）", () => {
    const [candidate] = candidatesFromTimeline([event(0, "webgl.invalid-enum", "warn")]);
    expect(candidate?.severity).toBe("advisory");
    expect(candidate?.expression.max).toBeGreaterThan(0);
  });

  test("未收录事件 id → custom + advisory，不猜原因", () => {
    const [candidate] = candidatesFromTimeline([event(0, "totally-unknown", "error")]);
    expect(candidate?.ruleId).toBe("custom.review_event");
    expect(candidate?.severity).toBe("advisory");
    expect(candidate?.action.kind).toBe("review-event");
  });

  test("纯 info 事件不产生候选", () => {
    expect(candidatesFromTimeline([event(0, "regex.token.ok", "info")])).toHaveLength(0);
  });

  test("同一事件多次出现合并为一个候选并保留全部证据", () => {
    const candidates = candidatesFromTimeline([
      event(1, "resource.http-error", "error", 2),
      event(5, "resource.http-error", "error", 1),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.evidence.map(item => item.seq)).toEqual([1, 5]);
  });

  test("真实 signal.json 派生并落盘（error 阻断、warn 提示）", async () => {
    const root = await mkdtemp(join(tmpdir(), "derive-"));
    const signal = join(root, "signal.json");
    await writeFile(signal, JSON.stringify({
      version: "0.1",
      timeline: [
        event(0, "resource.http-error", "error"),
        event(1, "audio.not-loaded", "warn", 3),
        event(2, "regex.token.ok", "info"),
      ],
    }));
    const result = await runDerive(signal, root);
    expect(result.total).toBe(2);
    expect(result.blocking).toBe(1);
    expect(result.advisory).toBe(1);
  });

  test("没有 timeline 明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "derive-"));
    const signal = join(root, "signal.json");
    await writeFile(signal, JSON.stringify({ version: "0.1" }));
    await expect(runDerive(signal, root)).rejects.toThrow("SIGNAL_TIMELINE_MISSING");
  });
});
