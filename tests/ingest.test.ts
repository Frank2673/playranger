import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildTimeline, extractEventId, sanitizeNote, summarizeIngest, runIngest } from "../packages/runner/src/ingest.ts";

const msg = (text: string, type = "log") => ({ type, text });

describe("日志摄入（T2.1 / D8）", () => {
  test("结构化标记被归一化为事件 id", () => {
    expect(extractEventId(msg("REGEX_TOKEN_OK token=A progress=1/3")).id).toBe("regex.token.ok");
    expect(extractEventId(msg("REGEX_GATE_PASS pattern=A[BC]{2}")).id).toBe("regex.gate.pass");
    expect(extractEventId(msg("CHECKPOINT_ACTIVATED respawn=(0,2,6)")).id).toBe("checkpoint.activated");
    expect(extractEventId(msg("PLAYER_MECH_RIG built height=2.32m")).id).toBe("player.mech.rig");
  });

  test("错误与警告类被单独归类", () => {
    expect(extractEventId(msg("Trying to get length of sound which is not loaded yet."))).toEqual({
      id: "audio.not-loaded", severity: "warn",
    });
    expect(extractEventId(msg("WebGL: INVALID_ENUM: getParameter: invalid parameter name"))).toEqual({
      id: "webgl.invalid-enum", severity: "warn",
    });
    expect(extractEventId(msg("Failed to load resource: the server responded with a status of 404 (File not found)")))
      .toEqual({ id: "resource.http-error", severity: "error" });
    expect(extractEventId(msg("random text", "error")).id).toBe("console.error");
  });

  test("连续同类合并为 repeat，不新增条目", () => {
    const timeline = buildTimeline([
      msg("Trying to get length of sound which is not loaded yet."),
      msg("Trying to get length of sound which is not loaded yet."),
      msg("REGEX_TOKEN_OK token=A"),
      msg("Trying to get length of sound which is not loaded yet."),
    ]);
    expect(timeline).toHaveLength(3);
    expect(timeline[0]?.repeat).toBe(2);
    expect(timeline[1]?.id).toBe("regex.token.ok");
    expect(timeline[2]?.repeat).toBe(1);
  });

  test("摘要脱敏：绝对路径与 Bearer 一律遮蔽", () => {
    const note = sanitizeNote("error at D:\\secret\\project\\file.ts and Bearer abc123def");
    expect(note).not.toContain("D:\\");
    expect(note).not.toContain("abc123def");
    expect(note).toContain("<path>");
    expect(sanitizeNote("a".repeat(300)).length).toBeLessThanOrEqual(120);
  });

  test("压缩比按条目数计算，重复刷屏不会抬高错误数", () => {
    const messages = [
      msg("REGEX_TOKEN_OK token=A"),
      ...Array.from({ length: 9 }, () => msg("Trying to get length of sound which is not loaded yet.")),
    ];
    const timeline = buildTimeline(messages);
    const summary = summarizeIngest(messages, timeline);
    expect(summary.rawMessages).toBe(10);
    expect(summary.events).toBe(2);
    expect(summary.compressionRatio).toBe(0.8);
    expect(summary.uniqueIds).toBe(2);
    expect(summary.warnings).toBe(1);
  });

  test("真实 artifact 结构可读（diagnostics.console）", async () => {
    const root = await mkdtemp(join(tmpdir(), "ingest-"));
    const path = join(root, "artifact.json");
    await writeFile(path, JSON.stringify({
      diagnostics: {
        console: [
          { type: "log", text: "REGEX_TOKEN_OK token=A" },
          { type: "log", text: "REGEX_GATE_PASS pattern=A[BC]{2}" },
        ],
      },
    }));
    const result = await runIngest(path, root);
    expect(result.summary.rawMessages).toBe(2);
    expect(result.summary.events).toBe(2);
    expect(result.firstEvents).toEqual(["regex.token.ok", "regex.gate.pass"]);
  });

  test("空输入明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "ingest-"));
    const path = join(root, "artifact.json");
    await writeFile(path, JSON.stringify({ diagnostics: { console: [] } }));
    await expect(runIngest(path, root)).rejects.toThrow("INGEST_EMPTY_INPUT");
  });
});
