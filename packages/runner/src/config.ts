import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as z from "zod";
import { isSafeRunsDir } from "./paths.ts";

/**
 * 本地配置（2026-11-18）。
 *
 * 目的：让 `demo / explore / tune` 不用每次带参数，也便于实测时固定场景。
 * 优先级：CLI 参数 > `.playrangerrc.json` > 内置默认。
 *
 * 纪律：非法 JSON 或非法字段一律报具名错误码，**不静默忽略**——
 * 悄悄用默认值会让「我明明配了」变成排查黑洞。
 */
export const PlayRangerConfigSchema = z.object({
  game: z.string().min(1).max(40).optional(),
  scenario: z.enum(["normal", "duplicate-reward", "blocked-route"]).optional(),
  provider: z.enum(["baseline", "model"]).optional(),
  /** 产物目录（相对仓库根）；绝对路径与 `..` 一律拒绝。 */
  runsDir: z.string().min(1).max(120).refine(isSafeRunsDir, { message: "RUNS_DIR_MUST_STAY_INSIDE_ROOT" }).optional(),
  budgets: z.object({
    maxActions: z.number().int().min(1).max(1000).optional(),
    maxModelCalls: z.number().int().min(0).max(1000).optional(),
    maxMs: z.number().int().min(1000).max(3_600_000).optional(),
  }).strict().optional(),
}).strict();

export type PlayRangerConfig = z.infer<typeof PlayRangerConfigSchema>;

export interface LoadedConfig {
  /** 实际读取的文件；没有配置文件时为 null。 */
  path: string | null;
  config: PlayRangerConfig;
}

export function configPath(root: string): string {
  const fromEnv = process.env.PLAYRANGER_CONFIG;
  if (fromEnv && fromEnv.trim() !== "") return resolve(fromEnv);
  return join(root, ".playrangerrc.json");
}

export function loadConfig(root: string): LoadedConfig {
  const path = configPath(root);
  if (!existsSync(path)) return { path: null, config: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("INVALID_CONFIG_JSON");
  }
  const parsed = PlayRangerConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error("INVALID_CONFIG");
  return { path, config: parsed.data };
}
