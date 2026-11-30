import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { BuildInfoSchema, PROTOCOL_VERSION, type BuildInfo } from "../../protocol/src/index.ts";
import { modelBuildHash } from "./artifact.ts";

const run = promisify(execFile);

export interface BuildInfoOverrides {
  gameId?: string;
  platform?: BuildInfo["platform"];
  resolution?: BuildInfo["resolution"];
  input?: BuildInfo["input"];
  locale?: string;
}

/** 工作树未提交 / 无 git 时返回 null —— 不虚构 commit。 */
async function gitCommit(root: string): Promise<string | null> {
  try {
    const status = await run("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: root, timeout: 5000 });
    if (status.stdout.trim()) return null;
    const { stdout } = await run("git", ["rev-parse", "--short=12", "HEAD"], { cwd: root, timeout: 5000 });
    const value = stdout.trim();
    return /^[a-f0-9]{7,40}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * 采集「被测游戏」的构建信息（不是工具自身的版本）。
 * buildHash 与 manifest.gameModelSha256 同源，因此证据包能对齐到同一份游戏代码。
 */
export async function collectBuildInfo(root: string, overrides: BuildInfoOverrides = {}): Promise<BuildInfo> {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  return BuildInfoSchema.parse({
    protocolVersion: PROTOCOL_VERSION,
    engine: "phaser",
    engineVersion: pkg.dependencies?.phaser ?? "unknown",
    gameId: overrides.gameId ?? "grid-fixture",
    commit: await gitCommit(root),
    buildHash: await modelBuildHash(root),
    platform: overrides.platform ?? "webgl",
    resolution: overrides.resolution ?? { width: 1280, height: 720 },
    locale: overrides.locale ?? "zh-CN",
    input: overrides.input ?? "keyboard-mouse",
    createdAt: new Date().toISOString(),
  });
}
