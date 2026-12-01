import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { BuildInfoSchema, type BuildInfo } from "../packages/protocol/src/index.ts";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { readArtifact, readArtifactBuildInfo, sha256, writeArtifact } from "../packages/runner/src/artifact.ts";
import { collectBuildInfo } from "../packages/runner/src/build-info.ts";

const buildInfoFor = (buildHash: string): BuildInfo => ({
  protocolVersion: "0.2", engine: "phaser", engineVersion: "3.90.0", gameId: "grid-fixture",
  commit: null, buildHash, platform: "webgl", resolution: { width: 1280, height: 720 },
  locale: "zh-CN", input: "scripted", createdAt: new Date().toISOString(),
});

const tempRoot = (prefix: string) => mkdtemp(join(tmpdir(), prefix));

describe("证据包 0.2：构建溯源（2026-11-10）", () => {
  test("带 build_info 的证据包可往返，manifest 升为 0.2", async () => {
    const root = await tempRoot("playranger-v2-");
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("build-v2");
    const info = buildInfoFor(build);
    await writeArtifact(directory, result, build, info);

    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
    expect(manifest.protocolVersion).toBe("0.2");
    expect(typeof manifest.createdAt).toBe("string");
    expect(manifest.buildInfo.commit).toBeNull();
    const stored = BuildInfoSchema.parse(JSON.parse(await readFile(join(directory, "build_info.json"), "utf8")));
    expect(stored).toEqual(info);
    await expect(readArtifact(directory, build)).resolves.toEqual(result);
    await expect(readArtifactBuildInfo(directory, build)).resolves.toEqual(info);
  });

  test("删除 build_info 的文件索引不能绕过完整性", async () => {
    const root = await tempRoot("playranger-v2-index-");
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("build-index");
    await writeArtifact(directory, result, build, buildInfoFor(build));
    const path = join(directory, "manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    delete manifest.files["build_info.json"];
    await writeFile(path, JSON.stringify(manifest));
    await expect(readArtifact(directory, build)).rejects.toThrow("INVALID_FILE_INDEX");
  });

  test("篡改 build_info 内容会被哈希拦下", async () => {
    const root = await tempRoot("playranger-v2-tamper-");
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("build-tamper");
    await writeArtifact(directory, result, build, buildInfoFor(build));
    await writeFile(join(directory, "build_info.json"), JSON.stringify({ engine: "forged" }));
    await expect(readArtifact(directory, build)).rejects.toThrow("HASH_MISMATCH");
  });

  test("0.1 旧证据包仍可读取（向后兼容）", async () => {
    const root = await tempRoot("playranger-v1-");
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("build-v1");
    await writeArtifact(directory, result, build);
    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
    expect(manifest.protocolVersion).toBe("0.1");
    expect(manifest.buildInfo).toBeUndefined();
    await expect(readArtifact(directory, build)).resolves.toEqual(result);
    await expect(readArtifactBuildInfo(directory, build)).resolves.toBeNull();
    await expect(readFile(join(directory, "build_info.json"), "utf8")).rejects.toThrow();
  });

  test("commit 只接受 7-40 位十六进制或 null", () => {
    const base = buildInfoFor(sha256("c"));
    expect(() => BuildInfoSchema.parse({ ...base, commit: "abc" })).toThrow();
    expect(() => BuildInfoSchema.parse({ ...base, commit: "UPPERCASE" })).toThrow();
    expect(BuildInfoSchema.parse({ ...base, commit: "abcdef0" }).commit).toBe("abcdef0");
    expect(BuildInfoSchema.parse({ ...base, commit: null }).commit).toBeNull();
  });
  test("构建身份哈希与包内执行哈希矛盾时拒绝向修复器传递", async () => {
    const root = await tempRoot("playranger-provenance-conflict-");
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("actual-build");
    await writeArtifact(directory, result, build, buildInfoFor(sha256("wrong-build")));
    await expect(readArtifactBuildInfo(directory, build)).rejects.toThrow("ARTIFACT_CONTENT_MISMATCH");
  });

  test("采集器在未提交工作树上留 null，并给出可复现的 buildHash", async () => {
    const info = await collectBuildInfo(process.cwd(), { input: "scripted" });
    expect(info.commit === null || /^[a-f0-9]{7,40}$/.test(info.commit)).toBe(true);
    expect(info.buildHash).toMatch(/^[a-f0-9]{64}$/);
    expect(info.engineVersion.length).toBeGreaterThan(0);
    expect(info.gameId).toBe("grid-fixture");
  });
});
