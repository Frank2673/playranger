import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { snapshotIfChanged, undoLast } from "../packages/runner/src/memory-undo.ts";

async function setup(): Promise<{ vault: string; project: string; doc: string }> {
  const root = await mkdtemp(join(tmpdir(), "mem-"));
  const vault = join(root, "vault");
  const project = join(root, "proj");
  await mkdir(vault, { recursive: true });
  await mkdir(project, { recursive: true });
  const doc = join(project, "notes.md");
  await writeFile(doc, "v1\n");
  return { vault, project, doc };
}

describe("记忆增量：自动快照 + 回滚（T2.3 / D16）", () => {
  test("内容没变不新增快照；变了才新增", async () => {
    const { vault, project, doc } = await setup();
    const first = await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    expect(first.created).toBe(true);
    const second = await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    expect(second.created).toBe(false);
    expect(second.snapshotId).toBe(first.snapshotId);

    await writeFile(doc, "v2\n");
    const third = await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    expect(third.created).toBe(true);
    expect(third.changed).toEqual(["notes.md"]);
  });

  test("默认回滚只导出副本，不动原文件", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);

    const result = await undoLast(vault, project, "p1", ["notes.md"]);
    expect(result.mode).toBe("copy");
    expect(result.restored).toEqual(["notes.md"]);
    expect(result.refused).toEqual([]);
    expect(await readFile(doc, "utf8")).toBe("v2\n");
  });

  test("--apply 写回上一个版本", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);

    const result = await undoLast(vault, project, "p1", ["notes.md"], { apply: true });
    expect(result.mode).toBe("apply");
    expect(result.restored).toEqual(["notes.md"]);
    expect(await readFile(doc, "utf8")).toBe("v1\n");
  });

  test("快照后又被改动：拒绝写回（防覆盖未保存内容）", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v3-unsaved\n");

    const result = await undoLast(vault, project, "p1", ["notes.md"], { apply: true });
    expect(result.restored).toEqual([]);
    expect(result.refused[0]?.reason).toBe("CHANGED_SINCE_SNAPSHOT");
    expect(await readFile(doc, "utf8")).toBe("v3-unsaved\n");
  });

  test("上一个快照里没有的新文件不自动删除", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await writeFile(join(project, "new.md"), "added\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md", "new.md"]);

    const result = await undoLast(vault, project, "p1", ["new.md"], { apply: true });
    expect(result.restored).toEqual([]);
    expect(result.refused[0]?.reason).toBe("ADDED_SINCE_PARENT");
    expect(await readFile(join(project, "new.md"), "utf8")).toBe("added\n");
  });

  test("--to latest：文件被删后恢复到最后一次快照", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    const { rm } = await import("node:fs/promises");
    await rm(doc);

    const result = await undoLast(vault, project, "p1", ["notes.md"], { apply: true, to: "latest" });
    expect(result.to).toBe("latest");
    expect(result.restored).toEqual(["notes.md"]);
    expect(await readFile(doc, "utf8")).toBe("v2\n");
  });

  test("--to latest：内容已是最后一版时不重复写", async () => {
    const { vault, project } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    const result = await undoLast(vault, project, "p1", ["notes.md"], { apply: true, to: "latest" });
    expect(result.restored).toEqual([]);
    expect(result.refused[0]?.reason).toBe("ALREADY_AT_LATEST");
  });

  test("--to parent：覆盖后的内容会被记录为 discarded（便于追查）", async () => {
    const { vault, project, doc } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await writeFile(doc, "v2\n");
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    const result = await undoLast(vault, project, "p1", ["notes.md"], { apply: true });
    expect(result.discarded[0]?.path).toBe("notes.md");
    expect(await readFile(doc, "utf8")).toBe("v1\n");
  });

  test("只有一个快照时回滚明确报错", async () => {
    const { vault, project } = await setup();
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
    await expect(undoLast(vault, project, "p1", ["notes.md"])).rejects.toThrow("MEMORY_NO_PARENT");
  });
});
