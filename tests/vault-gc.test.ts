import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { snapshotIfChanged } from "../packages/runner/src/memory-undo.ts";
import { listDocumentSnapshots } from "../packages/runner/src/document-vault.ts";
import { applyGc, planGc } from "../packages/runner/src/vault-gc.ts";

async function seed(snapshots: number): Promise<{ vault: string; project: string }> {
  const root = await mkdtemp(join(tmpdir(), "gc-"));
  const vault = join(root, "vault");
  const project = join(root, "proj");
  await mkdir(vault, { recursive: true });
  await mkdir(project, { recursive: true });
  for (let index = 0; index < snapshots; index++) {
    await writeFile(join(project, "notes.md"), `v${index}\n`);
    await snapshotIfChanged(vault, project, "p1", ["notes.md"]);
  }
  return { vault, project };
}

describe("保护库保留与回收（T2.3 / D19）", () => {
  test("保留最新 N 个，其余进删除计划", async () => {
    const { vault, project } = await seed(5);
    const plan = await planGc(vault, project, "p1", { keep: 2 });
    expect(plan.total).toBe(5);
    expect(plan.deleteSnapshots).toHaveLength(3);
    expect(plan.dryRun).toBe(true);
    expect(plan.bytesFreed).toBeGreaterThan(0);

    const ids = (await listDocumentSnapshots(vault, project, "p1")).map(snapshot => snapshot.snapshotId);
    for (const kept of ids.slice(0, 2)) expect(plan.deleteSnapshots).not.toContain(kept);
  });

  test("keep 大于总数时不动", async () => {
    const { vault, project } = await seed(2);
    const plan = await planGc(vault, project, "p1", { keep: 10 });
    expect(plan.deleteSnapshots).toEqual([]);
    expect(plan.deleteObjects).toEqual([]);
  });

  test("默认 dry-run 不删文件；--yes 才真删", async () => {
    const { vault, project } = await seed(4);
    const before = (await listDocumentSnapshots(vault, project, "p1")).length;

    const dry = await applyGc(vault, project, "p1", { keep: 2 });
    expect(dry.applied).toBe(false);
    expect((await listDocumentSnapshots(vault, project, "p1")).length).toBe(before);

    const real = await applyGc(vault, project, "p1", { keep: 2, yes: true });
    expect(real.applied).toBe(true);
    expect(real.deletedSnapshots).toBe(2);
    expect((await listDocumentSnapshots(vault, project, "p1")).length).toBe(2);
  });

  test("只删无引用对象：保留快照引用的对象仍在", async () => {
    const { vault, project } = await seed(3);
    const kept = (await listDocumentSnapshots(vault, project, "p1"))[0]!;
    await applyGc(vault, project, "p1", { keep: 1, yes: true });
    const snapshots = await listDocumentSnapshots(vault, project, "p1");
    expect(snapshots).toHaveLength(1);
    // 最新快照仍可读：其对象没被删掉
    const directory = join(vault, `p1-${kept.projectKey.slice(0, 16)}`, "objects", kept.files[0]!.sha256);
    expect((await readFile(directory)).toString()).toBe("v2\n");
  });
});
