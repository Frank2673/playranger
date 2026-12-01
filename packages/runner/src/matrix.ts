import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRepro, type Repro } from "./repro.ts";
import { findPlatform, platformRegistry, runOnPlatform, type PlatformId, type PlatformRun } from "./platforms.ts";
import { runsRoot } from "./paths.ts";

/**
 * 跨端矩阵（T2.4 / D21，2026-11-10）。
 *
 * 同一份复现，按平台 × 重复次数执行，判定三件事：
 * 1) **一致性**：同一平台重复 N 次，终态离散摘要是否相同；
 * 2) **flaky 隔离**：同一平台多次结果不一致 → 标记 flaky 并隔离（不进产品判定，进测试债）；
 * 3) **跨端差异**：只有 ≥2 个平台可用时才比较，差异即阻塞。
 */

export type PlatformClassification = "consistent" | "flaky" | "failed" | "unavailable";

export interface PlatformSummary {
  platform: PlatformId;
  available: boolean;
  reason: string;
  runs: PlatformRun[];
  digest: string | null;
  classification: PlatformClassification;
  quarantined: boolean;
}

export interface MatrixVerdict {
  platforms: PlatformSummary[];
  crossPlatform: { comparable: boolean; uniqueDigests: number; divergent: PlatformId[] };
  blocking: boolean;
  reason: string;
}

/** 纯判定：把某平台的多次执行归到 consistent / flaky / failed。 */
export function classifyPlatform(runs: readonly PlatformRun[]): Classification0 {
  if (runs.length === 0) return { classification: "failed", digest: null, quarantined: false };
  const errored = runs.filter(run => run.error !== null);
  const digests = new Set(runs.map(run => run.digest));
  if (errored.length > 0) {
    return { classification: "failed", digest: null, quarantined: false };
  }
  if (digests.size === 1) {
    return { classification: "consistent", digest: runs[0]!.digest, quarantined: false };
  }
  // 同一平台多次结果不同：测试本身不可信，隔离而不是判产品坏。
  return { classification: "flaky", digest: null, quarantined: true };
}

interface Classification0 {
  classification: Exclude<PlatformClassification, "unavailable">;
  digest: string | null;
  quarantined: boolean;
}

export function judgeMatrix(platforms: readonly PlatformSummary[]): MatrixVerdict {
  const available = platforms.filter(item => item.available);
  const failed = available.filter(item => item.classification === "failed");
  const consistent = available.filter(item => item.classification === "consistent");
  const digests = new Set(consistent.map(item => item.digest));

  if (available.length < 2) {
    return {
      platforms: [...platforms],
      crossPlatform: { comparable: false, uniqueDigests: digests.size, divergent: [] },
      blocking: failed.length > 0,
      reason: `只有 ${available.length} 个平台可用，跨端比较不可用；单平台结论仍需一致。`,
    };
  }
  const divergent = digests.size > 1 ? consistent.map(item => item.platform) : [];
  return {
    platforms: [...platforms],
    crossPlatform: { comparable: true, uniqueDigests: digests.size, divergent },
    blocking: failed.length > 0 || divergent.length > 0,
    reason: divergent.length > 0
      ? "跨端终态不一致：同一脚本在不同平台得到不同离散状态"
      : "跨端终态一致",
  };
}

export interface MatrixRunResult {
  directory: string;
  verdict: MatrixVerdict;
  elapsedMs: number;
}

export async function runMatrix(
  reproPath: string, root: string,
  options: { repeats?: number; platforms?: string[]; runsDir?: string } = {},
): Promise<MatrixRunResult> {
  const startedAt = Date.now();
  const repro = parseRepro(JSON.parse(await readFile(reproPath, "utf8")));
  const repeats = Math.max(1, Math.min(5, options.repeats ?? 2));
  const requested = (options.platforms ?? platformRegistry().map(item => item.id))
    .map(id => findPlatform(id.trim()))
    .filter((item): item is NonNullable<typeof item> => item !== null);
  if (requested.length === 0) throw new Error("MATRIX_PLATFORM_UNKNOWN");

  const platforms: PlatformSummary[] = [];
  for (const info of requested) {
    if (!info.available) {
      platforms.push({
        platform: info.id, available: false, reason: info.reason, runs: [],
        digest: null, classification: "unavailable", quarantined: false,
      });
      continue;
    }
    const runs: PlatformRun[] = [];
    for (let repeat = 1; repeat <= repeats; repeat++) {
      runs.push(await runOnPlatform(info.id, repro, repeat));
    }
    const classified = classifyPlatform(runs);
    platforms.push({
      platform: info.id, available: true, reason: info.reason, runs,
      digest: classified.digest, classification: classified.classification,
      quarantined: classified.quarantined,
    });
  }

  const verdict = judgeMatrix(platforms);
  const directory = join(runsRoot(root, options.runsDir), `matrix-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "matrix.json"), JSON.stringify({
    reproId: repro.id, repeats, verdict, elapsedMs: Date.now() - startedAt,
  }, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Cross-platform matrix",
    "",
    `- repro：${repro.id}`,
    `- 重复：${repeats} 次 / 平台`,
    `- 结论：**${verdict.blocking ? "FAIL" : "PASS"}** —— ${verdict.reason}`,
    "",
    "| 平台 | 可用 | 判定 | 终态摘要 | 各次耗时 |",
    "|---|---|---|---|---|",
    ...platforms.map(item => `| ${item.platform} | ${item.available ? "是" : "否"} | ${item.classification}`
      + ` | ${item.digest ?? "-"} | ${item.runs.map(run => `${run.ms}ms${run.error ? `(${run.error})` : ""}`).join(" / ") || "-"} |`),
    "",
    "## 口径",
    "",
    "- flaky（同平台多次不一致）标记为**隔离**：不进产品判定，算测试债。",
    "- 跨端比较只在 ≥2 个平台可用时进行；差异即阻塞。",
    "- 不可用平台写原因（PC 无状态桥），**不拿截图猜状态**。",
  ].join("\n"));

  return { directory, verdict, elapsedMs: Date.now() - startedAt };
}
