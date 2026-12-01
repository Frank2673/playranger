import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  collectEvidence, diffEvidence, runPreflightDiff, type CollectedEvidence, type DiffEntry,
} from "../packages/runner/src/preflight-diff.ts";

const entry = (key: string, severity: DiffEntry["severity"] = "high", metric?: number): DiffEntry => ({
  key, kind: key.startsWith("budget") ? "budget" : "rule",
  severity, label: key, message: metric === undefined ? "m" : `${metric} MiB`,
  ...(metric === undefined ? {} : { metric }),
});

const collected = (entries: DiffEntry[], sources: CollectedEvidence["sources"] = ["rule"]): CollectedEvidence => ({
  entries, sources, missing: [], scopes: {},
});

describe("三类体检的增量对比（T2.2 / D14）", () => {
  test("新增 / 仍在 / 已消失 三态", () => {
    const baseline = collected([entry("rule:a:x"), entry("rule:b:x")]);
    const current = collected([entry("rule:b:x"), entry("rule:c:x")]);
    const diff = diffEvidence(baseline, current);
    expect(diff.introduced.map(item => item.key)).toEqual(["rule:c:x"]);
    expect(diff.persistent.map(item => item.key)).toEqual(["rule:b:x"]);
    expect(diff.resolved.map(item => item.key)).toEqual(["rule:a:x"]);
    expect(diff.comparable).toBe(true);
  });

  test("同类 key 的数值变化进 changed，不进 persistent", () => {
    const baseline = collected([entry("budget:__total__", "info", 8)], ["budget"]);
    const current = collected([entry("budget:__total__", "info", 12)], ["budget"]);
    const diff = diffEvidence(baseline, current);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]?.after.metric).toBe(12);
    expect(diff.persistent).toEqual([]);
  });

  test("严重度变化也算 changed", () => {
    const diff = diffEvidence(collected([entry("rule:a", "medium")]), collected([entry("rule:a", "high")]));
    expect(diff.changed).toHaveLength(1);
  });

  test("检查面不一致：不可比，且不给 resolved（没查 ≠ 已修复）", () => {
    const baseline = collected([entry("guid:X:F:g")], ["guid", "rule"]);
    const current = collected([], ["rule"]);
    const diff = diffEvidence(baseline, current);
    expect(diff.comparable).toBe(false);
    expect(diff.resolved).toEqual([]);
    expect(diff.reason).toContain("不给出");
  });

  test("检查范围不一致（同类型但参数不同）也不可比", () => {
    const baseline: CollectedEvidence = {
      entries: [entry("guid:X:F:g")], sources: ["guid"], missing: [], scopes: { guid: "guid:2086" },
    };
    const current: CollectedEvidence = {
      entries: [], sources: ["guid"], missing: [], scopes: { guid: "guid:7094" },
    };
    const diff = diffEvidence(baseline, current);
    expect(diff.comparable).toBe(false);
    expect(diff.scopeMismatch).toEqual(["guid"]);
    expect(diff.resolved).toEqual([]);
    expect(diff.reason).toContain("检查范围不同");
  });

  test("从真实产物目录收集三类证据", async () => {
    const dir = await mkdtemp(join(tmpdir(), "diff-"));
    await writeFile(join(dir, "report.json"), JSON.stringify({
      findings: [{ ruleId: "tag.required_missing", severity: "high", message: "缺 Enemy", evidence: "Enemy" }],
    }));
    await writeFile(join(dir, "closure.json"), JSON.stringify({
      findings: [{ code: "MISSING_GUID_TARGET", severity: "high", file: "A.unity", guid: "a".repeat(32), message: "断链" }],
    }));
    await writeFile(join(dir, "budget.json"), JSON.stringify({
      totalMib: 8.5, items: [{ name: "ground_a", mib: 2 }],
    }));
    const evidence = await collectEvidence(dir);
    expect(evidence.sources.sort()).toEqual(["budget", "guid", "rule"]);
    expect(evidence.entries.map(item => item.key)).toContain("budget:__total__");
    expect(evidence.entries).toHaveLength(4);
  });

  test("落盘报告并给出阻塞判定", async () => {
    const root = await mkdtemp(join(tmpdir(), "diff-"));
    const baselineDir = join(root, "baseline");
    const currentDir = join(root, "current");
    await mkdir(baselineDir, { recursive: true });
    await mkdir(currentDir, { recursive: true });
    await writeFile(join(baselineDir, "budget.json"), JSON.stringify({ totalMib: 8, items: [] }));
    await writeFile(join(currentDir, "budget.json"), JSON.stringify({
      totalMib: 12, items: [{ name: "new_tex", mib: 2 }],
    }));
    const result = await runPreflightDiff(baselineDir, currentDir, root);
    expect(result.diff.changed).toHaveLength(1);
    expect(result.diff.introduced).toHaveLength(1);
    expect(result.blocking).toBe(true);
  });

  test("两侧都没有产物明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "diff-"));
    const a = join(root, "a");
    const b = join(root, "b");
    await mkdir(a, { recursive: true });
    await mkdir(b, { recursive: true });
    await expect(runPreflightDiff(a, b, root)).rejects.toThrow("DIFF_NO_EVIDENCE");
  });
});
