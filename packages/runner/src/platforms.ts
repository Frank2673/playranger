import type { Repro } from "./repro.ts";
import { executeSequence } from "./sequence-run.ts";

/**
 * 平台抽象（T2.4 / D21，2026-11-10）。
 *
 * 目标：同一份复现脚本可以指明"在哪个平台跑"，并把跨端差异做成可比较的数据。
 * 现实约束（不假装）：PC 构建目前**没有状态桥**——`PlayRangerBridge` 只在 WebGL 里注入，
 * 所以 desktop 只能声明"不可用 + 原因"，不能拿截图猜状态。
 */

export type PlatformId = "webgl" | "desktop";

export interface PlatformInfo {
  id: PlatformId;
  available: boolean;
  reason: string;
  /** 状态来源：桥 / 无。 */
  stateSource: "bridge" | "none";
}

export function platformRegistry(): PlatformInfo[] {
  return [
    {
      id: "webgl",
      available: true,
      reason: "通过 window.playranger 桥读取离散状态",
      stateSource: "bridge",
    },
    {
      id: "desktop",
      available: false,
      reason: "PC 构建没有状态桥（Bridge 仅在 WebGL 注入）；不拿截图猜状态，故标记不可用",
      stateSource: "none",
    },
  ];
}

export function findPlatform(id: string): PlatformInfo | null {
  return platformRegistry().find(item => item.id === id) ?? null;
}

export interface PlatformRun {
  platform: PlatformId;
  repeat: number;
  digest: string | null;
  ms: number;
  error: string | null;
}

/** 单次执行（目前只有 webgl 有实现）。 */
export async function runOnPlatform(
  platform: PlatformId, repro: Repro, repeat: number,
): Promise<PlatformRun> {
  const startedAt = Date.now();
  if (platform !== "webgl") {
    return { platform, repeat, digest: null, ms: 0, error: "PLATFORM_UNAVAILABLE" };
  }
  try {
    const run = await executeSequence(repro, repro.steps);
    if (run.readyMs === null) {
      return { platform, repeat, digest: null, ms: Date.now() - startedAt, error: "PLATFORM_NOT_READY" };
    }
    return { platform, repeat, digest: run.finalDigest || null, ms: Date.now() - startedAt, error: null };
  } catch (error) {
    return {
      platform, repeat, digest: null, ms: Date.now() - startedAt,
      error: String((error as Error).message).split(" ")[0] ?? "PLATFORM_RUN_FAILED",
    };
  }
}
