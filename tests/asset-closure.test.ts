import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildGuidIndex, checkClosure, extractGuidRefs, parseMetaGuid, runAssetClosure,
} from "../packages/runner/src/asset-closure.ts";

const G1 = "a".repeat(32);
const G2 = "b".repeat(32);

describe("Unity GUID 引用闭包（T2.2 / D11）", () => {
  test("从 .meta 里读 guid", () => {
    expect(parseMetaGuid("fileFormatVersion: 2\nguid: " + G1 + "\n"))?.toBe(G1);
    expect(parseMetaGuid("fileFormatVersion: 2\n")).toBeNull();
    expect(parseMetaGuid("guid: " + G1.toUpperCase() + "\n")).toBe(G1);
  });

  test("提取引用并去重（小写归一）", () => {
    const text = `m_Materials:
- {fileID: 2100000, guid: ${G1}, type: 2}
- {fileID: 2100000, guid: ${G1.toUpperCase()}, type: 2}
- {fileID: 2100000, guid: ${G2}, type: 2}`;
    expect(extractGuidRefs(text).sort()).toEqual([G1, G2].sort());
  });

  test("重复 GUID 记 high（Unity 会静默取其中一个）", () => {
    const { index, duplicates } = buildGuidIndex([
      { metaPath: "A.mat.meta", assetPath: "A.mat", text: `guid: ${G1}` },
      { metaPath: "B.mat.meta", assetPath: "B.mat", text: `guid: ${G1}` },
    ]);
    expect(index.size).toBe(1);
    expect(duplicates[0]?.code).toBe("DUPLICATE_GUID");
    expect(duplicates[0]?.severity).toBe("high");
  });

  test("断链与目标缺失分别判定", () => {
    const { index } = buildGuidIndex([
      { metaPath: "A.mat.meta", assetPath: "A.mat", text: `guid: ${G1}` },
    ]);
    const report = checkClosure(
      [{ file: "Scene.unity", text: `guid: ${G1}\nguid: ${G2}` }],
      index,
      assetPath => assetPath === "A.mat" ? false : true,
    );
    expect(report.findings.map(item => item.code).sort())
      .toEqual(["GUID_TARGET_MISSING_FILE", "MISSING_GUID_TARGET"]);
    expect(report.ok).toBe(false);
  });

  test("引用闭合时 ok，且不写项目文件", async () => {
    const root = await mkdtemp(join(tmpdir(), "closure-"));
    const project = join(root, "proj");
    await mkdir(join(project, "Assets"), { recursive: true });
    await writeFile(join(project, "Assets", "A.mat"), "material");
    await writeFile(join(project, "Assets", "A.mat.meta"), `guid: ${G1}`);
    const scene = `m_Materials:\n- {fileID: 2100000, guid: ${G1}, type: 2}\n`;
    await writeFile(join(project, "Assets", "Scene.unity"), scene);

    const result = await runAssetClosure(project, ["Assets/Scene.unity"], root);
    expect(result.report.indexedGuids).toBe(1);
    expect(result.report.findings).toEqual([]);
    expect(result.report.ok).toBe(true);
    expect(await readFile(join(project, "Assets", "Scene.unity"), "utf8")).toBe(scene);
  });

  test("断链被真实检出", async () => {
    const root = await mkdtemp(join(tmpdir(), "closure-"));
    const project = join(root, "proj");
    await mkdir(join(project, "Assets"), { recursive: true });
    await writeFile(join(project, "Assets", "Scene.unity"), `guid: ${G2}`);

    const result = await runAssetClosure(project, ["Assets/Scene.unity"], root);
    expect(result.report.findings[0]?.code).toBe("MISSING_GUID_TARGET");
    expect(result.report.ok).toBe(false);
  });

  test("符号链接逃逸被拒绝（无权限创建则跳过）", async () => {
    const root = await mkdtemp(join(tmpdir(), "closure-"));
    const outside = await mkdtemp(join(tmpdir(), "outside-"));
    const project = join(root, "proj");
    await mkdir(join(project, "Assets"), { recursive: true });
    const link = join(project, "Assets", "Escape.unity");
    try {
      await symlink(outside, link, "junction");
    } catch {
      return;
    }
    const result = await runAssetClosure(project, ["Assets/Escape.unity"], root);
    expect(result.report.findings.some(item => item.code === "SYMLINK_ESCAPE")).toBe(true);
    expect(result.report.ok).toBe(false);
  });

  test("文件夹 GUID（base64 形态）不被误判为断链", () => {
    const folderGuid = "XnlN4Xv8VHqqSbxR1Xp/tETqMdNWUHJasWz7bMmFHKxhT8rtp4aWE3g=";
    const { index } = buildGuidIndex([
      { metaPath: "Icons.meta", assetPath: "Icons", text: `fileFormatVersion: 2\nguid: ${folderGuid}\nfolderAsset: yes` },
    ]);
    expect(index.has(folderGuid)).toBe(true);
    const report = checkClosure(
      [{ file: "Scene.unity", text: `guid: ${folderGuid}` }],
      index,
      assetPath => assetPath === "Icons",
    );
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("没有 --scan 明确报错", async () => {
    const root = await mkdtemp(join(tmpdir(), "closure-"));
    const project = join(root, "proj");
    await mkdir(join(project, "Assets"), { recursive: true });
    await expect(runAssetClosure(project, [], root)).rejects.toThrow("CLOSURE_SCAN_REQUIRED");
  });
});
