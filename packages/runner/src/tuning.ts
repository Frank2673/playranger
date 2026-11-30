import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpisodeResult, GameState } from "../../protocol/src/index.ts";
import { runCampaign } from "./episode.ts";
import { gameRules } from "./games.ts";
import { createPlanner, tuningPolicies, type TuningPolicy } from "./policies.ts";
import { runsRoot } from "./paths.ts";
import { replay } from "./replay.ts";

/** 四种恢复配置：none / L1 / L1-L2 / L1-L2-L3（L3 才开第二轮）。 */
export const tuningModes = [
  { id: "none", levels: [] as ("L1" | "L2")[], strategy: false },
  { id: "L1", levels: ["L1"] as ("L1" | "L2")[], strategy: false },
  { id: "L1-L2", levels: ["L1", "L2"] as ("L1" | "L2")[], strategy: false },
  { id: "L1-L2-L3", levels: ["L1", "L2"] as ("L1" | "L2")[], strategy: true },
] as const;

export interface TuningRow {
  policy: TuningPolicy;
  mode: string;
  scenario: GameState["scenario"];
  /** 最后一轮的状态（L1-L2-L3 会跑两轮）。 */
  status: EpisodeResult["status"];
  rounds: number;
  actions: number;
  modelCalls: number;
  l1: number;
  l2: number;
  l3: number;
  discovered: boolean;
  reproduced: boolean;
  violations: number;
  error: string | null;
}

export interface TuningOptions {
  scenarios?: GameState["scenario"][];
  policies?: TuningPolicy[];
  /** 只跑这些恢复配置 id（默认全部四个）。 */
  modes?: string[];
  seed?: number;
  gameId?: string;
  /** 产物目录名（相对仓库根），默认 runs。 */
  runsDir?: string;
  maxActions?: number;
  maxModelCalls?: number;
  maxMs?: number;
}

export interface TuningResult {
  directory: string;
  seed: number;
  gameId: string;
  rows: TuningRow[];
}

/**
 * 离线对照实验：策略 × 恢复配置 × 场景。全部确定性，同一 seed 必得同一张表。
 * 结论只能读作「本夹具上恢复层级是否被触发 / 触发后是否仍能完成探索」，不是模型效果。
 */
export async function runTuning(root: string, options: TuningOptions = {}): Promise<TuningResult> {
  const scenarios = options.scenarios ?? ["duplicate-reward", "normal"];
  const policies = options.policies ?? [...tuningPolicies];
  const modes = options.modes
    ? tuningModes.filter(mode => options.modes!.includes(mode.id))
    : [...tuningModes];
  if (modes.length === 0) throw new Error("UNKNOWN_TUNING_MODE");
  const seed = options.seed ?? 20261112;
  const rules = gameRules(options.gameId ?? "grid-fixture");
  const directory = join(runsRoot(root, options.runsDir), `tuning-${randomUUID()}`);
  await mkdir(directory, { recursive: true });

  const rows: TuningRow[] = [];
  for (const scenario of scenarios) {
    for (const mode of modes) {
      for (const policy of policies) {
        const planner = createPlanner(policy, seed);
        const campaign = await runCampaign(rules.createInitialState(scenario), planner, {
          recovery: mode.levels.length > 0,
          recoveryLevels: [...mode.levels],
          strategyRecovery: mode.strategy,
          maxActions: options.maxActions ?? 40,
          maxModelCalls: options.maxModelCalls ?? 40,
          maxMs: options.maxMs ?? 120000,
        });
        const episodes = campaign.episodes;
        const counts = { L1: 0, L2: 0, L3: 0 };
        for (const event of [...episodes.flatMap(episode => episode.recoveries), ...campaign.strategyEvents]) {
          counts[event.level]++;
        }
        const failed = episodes.filter(episode => episode.status === "DEFECT_CONFIRMED");
        rows.push({
          policy, mode: mode.id, scenario,
          status: episodes.at(-1)!.status,
          rounds: episodes.length,
          actions: episodes.reduce((sum, episode) => sum + episode.steps.length, 0),
          modelCalls: episodes.reduce((sum, episode) => sum + episode.modelCalls, 0),
          l1: counts.L1, l2: counts.L2, l3: counts.L3,
          discovered: failed.length > 0,
          reproduced: failed.some(episode => replay(episode).reproduced),
          violations: episodes.reduce((sum, episode) =>
            sum + episode.steps.flatMap(step => step.assertions).filter(check => !check.passed).length, 0),
          error: episodes.find(episode => episode.error)?.error ?? null,
        });
      }
    }
  }

  await writeFile(join(directory, "matrix.json"), JSON.stringify({
    seed, gameId: rules.id, modes: modes.map(mode => mode.id), rows,
  }, null, 2), { flag: "wx" });
  await writeFile(join(directory, "report.md"), tuningMarkdown(rules.id, seed, rows), { flag: "wx" });
  return { directory, seed, gameId: rules.id, rows };
}

function tuningMarkdown(gameId: string, seed: number, rows: TuningRow[]): string {
  const discovered = rows.filter(row => row.discovered).length;
  return [
    "# 离线恢复对照（合成策略）", "",
    `游戏：\`${gameId}\`　种子：\`${seed}\`　行数：${rows.length}　发现缺陷：${discovered} 行`, "",
    "| 场景 | 策略 | 恢复 | 末轮状态 | 轮次 | 动作 | 调用 | L1/L2/L3 | 发现 | 复现 | 违规 |",
    "|---|---|---|---|---:|---:|---:|---|---|---|---:|",
    ...rows.map(row => `| ${row.scenario} | ${row.policy} | ${row.mode} | ${row.status} | ${row.rounds}`
      + ` | ${row.actions} | ${row.modelCalls} | ${row.l1}/${row.l2}/${row.l3}`
      + ` | ${row.discovered ? "是" : "否"} | ${row.reproduced ? "是" : "否"} | ${row.violations} |`),
    "", "## 限制", "",
    "- 策略是**合成策略**（`synthetic-*`），不是模型；本表不能当作 AI 效果。",
    "- L1/L2/L3 计数是「被触发次数」，不证明恢复让结果变好；只有「触发后是否仍完成探索」可读。",
    "- 同一夹具、单一 seed；换 seed 必须重跑并把新表一起保存。",
    "- L3 仅在 `L1-L2-L3` 配置下出现（第二轮共享总预算）。",
  ].join("\n");
}
