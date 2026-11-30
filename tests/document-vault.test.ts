import { mkdir, mkdtemp, readFile, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { listDocumentSnapshots, readProjectMemory, restoreDocumentCopy, safeDocumentPath, snapshotDocuments } from "../packages/runner/src/document-vault.ts";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "playraanger-vault-"));
  const project = join(root, "project");
  await mkdir(join(project, "docs"), { recursive: true });
  await writeFile(join(project, "docs", "design.md"), "# 用户自己的设计\n不要自动改风格。");
  return { root, project, vault: join(root, "vault") };
}
describe("项目隔离文档保护，不替代 Git 或外部备份", () => {
  test("快照后文档不在原路径，仍能导出恢复副本，不覆盖项目", async () => {
    const { root, project, vault } = await fixture();
    const snapshot = await snapshotDocuments(vault, project, "contest-tool", ["docs/design.md"]);
    // 移动测试夹具模拟误删，不删除任何用户文件。
    await rename(join(project, "docs", "design.md"), join(root, "moved-original.md"));
    const output = await restoreDocumentCopy(vault, project, "contest-tool", snapshot.snapshotId);
    expect(await readFile(join(output.directory, "docs", "design.md"), "utf8")).toContain("用户自己的设计");
    expect(output.originalProjectWritten).toBe(false);
    await expect(readFile(join(project, "docs", "design.md"))).rejects.toThrow();
    expect((await readProjectMemory(vault, project, "contest-tool")).length).toBe(2);
  });
  test("连续快照有父版本，旧内容保留，两个项目绝不串用", async () => {
    const { root, project, vault } = await fixture();
    const first = await snapshotDocuments(vault, project, "tool", ["docs/design.md"]);
    await writeFile(join(project, "docs/design.md"), "# 新设计");
    const second = await snapshotDocuments(vault, project, "tool", ["docs/design.md"]);
    expect(second.parentId).toBe(first.snapshotId);
    expect(await listDocumentSnapshots(vault, project, "tool")).toHaveLength(2);
    const restored = await restoreDocumentCopy(vault, project, "tool", first.snapshotId);
    expect(await readFile(join(restored.directory, "docs/design.md"), "utf8")).toContain("不要自动改风格");
    const other = join(root, "old-game"); await mkdir(other);
    expect(await listDocumentSnapshots(vault, other, "tool")).toHaveLength(0);
    await expect(restoreDocumentCopy(vault, other, "tool", first.snapshotId)).rejects.toThrow();
  });
  test("拒绝密钥命名、配置、遍历、二进制与疑似凭据文档", async () => {
    for (const value of ["../a.md", ".env", ".ssh/key.md", "docs/token.md", "C:/x.md", "a.json", "a\\b.md"]) {
      expect(() => safeDocumentPath(value)).toThrow();
    }
    const { project, vault } = await fixture();
    await writeFile(join(project, "docs/design.md"), "api_key=" + "TESTONLY".repeat(6));
    await expect(snapshotDocuments(vault, project, "tool", ["docs/design.md"])).rejects.toThrow("VAULT_SENSITIVE_CONTENT");
  });
  test("对象篡改阻止恢复，不用损坏内容覆盖用户项目", async () => {
    const { project, vault } = await fixture();
    const snapshot = await snapshotDocuments(vault, project, "tool", ["docs/design.md"]);
    const projectDir = (await readdir(vault))[0]!;
    await writeFile(join(vault, projectDir, "objects", snapshot.files[0]!.sha256), "tampered");
    await expect(restoreDocumentCopy(vault, project, "tool", snapshot.snapshotId)).rejects.toThrow("VAULT_INTEGRITY_FAILED");
    expect(await readFile(join(project, "docs/design.md"), "utf8")).toContain("用户自己的设计");
  });
  test("父目录链接越界被拒绝", async () => {
    const { root, project, vault } = await fixture();
    const outside = join(root, "outside"); await mkdir(outside);
    await writeFile(join(outside, "private.md"), "not authorized");
    await symlink(outside, join(project, "link"), process.platform === "win32" ? "junction" : "dir");
    await expect(snapshotDocuments(vault, project, "tool", ["link/private.md"])).rejects.toThrow("VAULT_UNSAFE_PATH");
  });
});
