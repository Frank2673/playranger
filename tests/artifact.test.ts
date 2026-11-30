import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { GameSession } from "../packages/sdk-web/src/index.ts";
import { BaselinePlanner } from "../packages/runner/src/policy.ts";
import { runEpisode } from "../packages/runner/src/episode.ts";
import { readArtifact, sha256, withinRoot, writeArtifact } from "../packages/runner/src/artifact.ts";

describe("可执行缺陷包", () => {
  test("往返、完整动作和缺失/篡改检查", async () => {
    const root = await mkdtemp(join(tmpdir(), "playranger-artifact-"));
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("test-build");
    await writeArtifact(directory, result, build);
    expect(await readArtifact(directory, build)).toEqual(result);
    await expect(readArtifact(directory, sha256("another-build"))).rejects.toThrow("BUILD_MISMATCH");
    await writeFile(join(directory, "actions.jsonl"), "{}");
    await expect(readArtifact(directory, build)).rejects.toThrow("HASH_MISMATCH");
  });
  test("manifest 不能通过删文件索引绕过完整性", async () => {
    const root = await mkdtemp(join(tmpdir(), "playranger-index-"));
    const directory = join(root, "case");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const build = sha256("build");
    await writeArtifact(directory, result, build);
    const path = join(directory, "manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    delete manifest.files["actions.jsonl"];
    await writeFile(path, JSON.stringify(manifest));
    await expect(readArtifact(directory, build)).rejects.toThrow("INVALID_FILE_INDEX");
  });
  test("拒绝路径越界与复用产物目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "playranger-path-"));
    await mkdir(join(root, "runs"));
    await writeFile(join(root, "outside.json"), "{}");
    await expect(withinRoot(join(root, "runs"), "../outside.json")).rejects.toThrow("PATH_OUTSIDE_RUNS");
    const result = await runEpisode(new GameSession(createInitialState()), new BaselinePlanner());
    const directory = join(root, "case");
    await writeArtifact(directory, result, sha256("x"));
    await expect(writeArtifact(directory, result, sha256("x"))).rejects.toThrow();
  });
});
