import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical, type EpisodeResult, type GameState } from "../../protocol/src/index.ts";
import { GameSession } from "../../sdk-web/src/index.ts";
import { sha256, writeArtifact } from "./artifact.ts";
import { runsRoot } from "./paths.ts";
import { runEpisode } from "./episode.ts";
import { gameRules } from "./games.ts";
import { BaselinePlanner } from "./policy.ts";

/**
 * 证据确定性与脱敏（2026-11-14）。
 *
 * 确定性只承诺：**同一构建 + 同一 Node 版本 + 同一策略**下，episode 内容与证据文件字节一致。
 * 跨机器、跨 Node 版本、跨依赖版本不在承诺范围内。
 */
export function episodeDigest(result: EpisodeResult): string {
  return sha256(canonical({
    status: result.status,
    provider: result.provider,
    modelCalls: result.modelCalls,
    error: result.error,
    initial: result.initial,
    recoveries: result.recoveries,
    steps: result.steps.map(step => ({
      action: step.action,
      before: step.before,
      after: step.after,
      transition: step.transition,
      assertions: step.assertions,
    })),
  }));
}

export interface LeakFinding { file: string; pattern: string }

const leakPatterns: { id: string; test: (text: string, root: string) => boolean }[] = [
  {
    id: "root-path",
    test: (text, root) => text.includes(root) || text.includes(root.replaceAll("\\", "\\\\")),
  },
  { id: "windows-drive-path", test: text => /[A-Za-z]:\\[^"\r\n]{2,}/.test(text) },
  { id: "bearer-token", test: text => /Bearer\s+[A-Za-z0-9._-]{8,}/.test(text) },
  { id: "api-key", test: text => /api[_-]?key["']?\s*[:=]\s*["'][A-Za-z0-9._-]{8,}/i.test(text) },
];

/** 扫描证据目录中的文本文件；命中绝对路径或凭据样式即视为泄漏。 */
export async function scanArtifactForLeaks(directory: string, root: string): Promise<LeakFinding[]> {
  const findings: LeakFinding[] = [];
  for (const name of (await readdir(directory)).sort()) {
    if (!/\.(json|jsonl|md|txt)$/.test(name)) continue;
    const text = await readFile(join(directory, name), "utf8");
    for (const pattern of leakPatterns) {
      if (pattern.test(text, root)) findings.push({ file: name, pattern: pattern.id });
    }
  }
  return findings;
}

async function directoryDigest(directory: string): Promise<string> {
  const names = (await readdir(directory)).sort();
  const parts: string[] = [];
  for (const name of names) {
    parts.push(`${name}\n${sha256(await readFile(join(directory, name), "utf8"))}`);
  }
  return sha256(parts.join("\n"));
}

export interface DeterminismReport {
  directory: string;
  gameId: string;
  scenario: GameState["scenario"];
  deterministic: boolean;
  artifactIdentical: boolean;
  digests: [string, string];
  artifactDigests: [string, string];
  leaks: LeakFinding[];
}

export async function verifyDeterminism(
  root: string,
  options: { scenario?: GameState["scenario"]; gameId?: string; runsDir?: string } = {},
): Promise<DeterminismReport> {
  const scenario = options.scenario ?? "duplicate-reward";
  const rules = gameRules(options.gameId ?? "grid-fixture");
  const directory = join(runsRoot(root, options.runsDir), `determinism-${randomUUID()}`);
  await mkdir(directory, { recursive: true });

  const digests: string[] = [];
  const artifactDigests: string[] = [];
  for (let index = 1; index <= 2; index++) {
    const session = new GameSession(rules.createInitialState(scenario), undefined, rules);
    const result = await runEpisode(session, new BaselinePlanner());
    digests.push(episodeDigest(result));
    const caseDirectory = join(directory, `case-${index}`);
    // 不传 buildInfo：v0.2 的 createdAt 会让两次产物字节不同，这里要比较「同内容」。
    await writeArtifact(caseDirectory, result, sha256("determinism-probe"));
    artifactDigests.push(await directoryDigest(caseDirectory));
  }

  const leaks = await scanArtifactForLeaks(join(directory, "case-1"), root);
  const report: DeterminismReport = {
    directory, gameId: rules.id, scenario,
    deterministic: digests[0] === digests[1],
    artifactIdentical: artifactDigests[0] === artifactDigests[1],
    digests: [digests[0]!, digests[1]!],
    artifactDigests: [artifactDigests[0]!, artifactDigests[1]!],
    leaks,
  };
  await writeFile(join(directory, "report.json"), JSON.stringify(report, null, 2));
  return report;
}
