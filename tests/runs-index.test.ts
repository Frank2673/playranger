import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { listRuns } from "../packages/runner/src/runs-index.ts";
import { VERSION, usageText } from "../packages/runner/src/usage.ts";

const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-index-"));

describe("runs 索引（第一版可用性）", () => {
  test("识别 case / l6 / determinism / repair 并给出摘要", async () => {
    const root = await tempRoot();
    const runs = join(root, "runs");
    await mkdir(join(runs, "case-a"), { recursive: true });
    await writeFile(join(runs, "case-a", "result.json"),
      JSON.stringify({ status: "DEFECT_CONFIRMED", steps: [{}, {}] }));
    await mkdir(join(runs, "l6-b"), { recursive: true });
    await writeFile(join(runs, "l6-b", "artifact.json"), JSON.stringify({ success: true, trap: true }));
    await mkdir(join(runs, "determinism-c"), { recursive: true });
    await writeFile(join(runs, "determinism-c", "report.json"),
      JSON.stringify({ deterministic: true, artifactIdentical: true, leaks: [] }));
    await mkdir(join(runs, "repair-d"), { recursive: true });
    await writeFile(join(runs, "repair-d", "verification.json"),
      JSON.stringify({ status: "PATCH_VALIDATED_PENDING_REVIEW", acceptancePassed: true, patchedReplayVerified: true }));

    const entries = await listRuns(root, 10);
    expect(entries).toHaveLength(4);
    const byKind = new Map(entries.map(entry => [entry.kind, entry]));
    expect(byKind.get("case")?.status).toBe("DEFECT_CONFIRMED");
    expect(byKind.get("case")?.actions).toBe(2);
    expect(byKind.get("l6")?.status).toBe("L6_PASS");
    expect(byKind.get("determinism")?.status).toBe("DETERMINISTIC");
    expect(byKind.get("repair")?.detail).toContain("acceptance=true");
  });

  test("坏目录不抛错，limit 生效且按时间倒序", async () => {
    const root = await tempRoot();
    const runs = join(root, "runs");
    await mkdir(join(runs, "case-old"), { recursive: true });
    await writeFile(join(runs, "case-old", "result.json"), "{not json");
    await mkdir(join(runs, "case-new"), { recursive: true });
    await writeFile(join(runs, "case-new", "result.json"),
      JSON.stringify({ status: "BUDGET_TRUNCATED", steps: [] }));
    const entries = await listRuns(root, 1);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.name).toBe("case-new");
    const all = await listRuns(root, 10);
    expect(all.find(entry => entry.name === "case-old")?.status).toBeNull();
  });

  test("识别 reflect 运行并摘要 verdict/clusters/regression", async () => {
    const root = await tempRoot();
    const runs = join(root, "runs");
    await mkdir(join(runs, "reflect-r"), { recursive: true });
    await writeFile(join(runs, "reflect-r", "reflect.json"), JSON.stringify({
      verdict: "fail", actions: 4, violations: 1, clusters: [{}],
      regression: { new: [], resolved: [], persistent: [{}] },
    }));
    const entries = await listRuns(root, 10);
    const reflect = entries.find(entry => entry.kind === "reflect");
    expect(reflect?.status).toBe("fail");
    expect(reflect?.actions).toBe(4);
    expect(reflect?.detail).toBe("clusters=1 violations=1 reg=new0/fix0/stay1");
  });

  test("usage 覆盖所有命令且版本与 package.json 同源", () => {
    for (const command of ["demo", "doctor", "list", "explore", "campaign", "replay",
      "report", "repair", "determinism", "tune", "preflight", "evaluate-model",
      "capture-visual", "visual-review", "check-change", "l6"]) {
      expect(usageText).toContain(command);
    }
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(usageText).toContain(`PlayRanger ${VERSION}`);
  });
});
