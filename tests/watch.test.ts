import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { detectChanges, runWatch } from "../packages/runner/src/watch.ts";
import { snapshotIfChanged } from "../packages/runner/src/memory-undo.ts";

async function setup(): Promise<{ vault: string; project: string; doc: string }> {
  const root = await mkdtemp(join(tmpdir(), "watch-"));
  const vault = join(root, "vault");
  const project = join(root, "proj");
  await mkdir(vault, { recursive: true });
  await mkdir(project, { recursive: true });
  const doc = join(project, "notes.md");
  await writeFile(doc, "v1\n");
  return { vault, project, doc };
}

describe("误删/覆盖提醒（T2.3 / D18）", () => {
  test("单次对比识别删除 / 修改 / 新增", async () => {
    const { project, doc } = await setup();
    const baseline = new Map<string, string | null>([["notes.md", "deadbeef"], ["gone.md", "cafebabe"]]);
    await writeFile(doc, "v2\n");
    await writeFile(join(project, "new.md"), "added\n");
    const events = await detectChanges(project, ["notes.md", "gone.md", "new.md"], baseline);
    const byPath = new Map(events.map(event => [event.path, event.kind]));
    expect(byPath.get("notes.md")).toBe("modified");
    expect(byPath.get("gone.md")).toBe("deleted");
    expect(byPath.get("new.md")).toBe("created");
  });

  test("以快照为基线：删除后 --once 立刻报事件", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");

    const result = await runWatch(vault, project, "p1", ["notes.md"], {
      seconds: 2, intervalMs: 100, once: true,
    });
    expect(result.baseline).toBe("snapshot");
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.kind).toBe("modified");
    expect(result.polls).toBeGreaterThanOrEqual(1);
  });

  test("没有快照时先建基线（created-now），不把现状当异常", async () => {
    const { vault, project } = await setup();
    const result = await runWatch(vault, project, "p1", ["notes.md"], {
      seconds: 0.4, intervalMs: 100, once: true,
    });
    expect(result.baseline).toBe("created-now");
    expect(result.events).toEqual([]);
  });

  test("监视期间删除文件会被报出来", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    const { rm } = await import("node:fs/promises");
    setTimeout(() => { void rm(doc); }, 150);
    const result = await runWatch(vault, project, "p1", ["notes.md"], {
      seconds: 3, intervalMs: 100, once: true,
    });
    expect(result.events.some(event => event.kind === "deleted")).toBe(true);
  });

  test("时长非法明确报错", async () => {
    const { vault, project } = await setup();
    await expect(runWatch(vault, project, "p1", ["notes.md"], { seconds: 0 }))
      .rejects.toThrow("WATCH_DURATION_INVALID");
  });
});
