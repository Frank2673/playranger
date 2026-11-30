import { randomUUID } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInitialState } from "../../../apps/grid-game/src/game/model.ts";
import { modelBuildHash, writeArtifact } from "./artifact.ts";
import { collectBuildInfo } from "./build-info.ts";
import { runCampaign } from "./episode.ts";
import { LocalModelClient, type ModelCallAudit, type ModelOptions } from "./model-client.ts";
import { checkSGLang } from "./preflight.ts";
import { runsRoot } from "./paths.ts";
import { replay } from "./replay.ts";

const modes = [
  { id: "none", levels: [] as ("L1" | "L2")[], strategy: false },
  { id: "L1", levels: ["L1"] as ("L1" | "L2")[], strategy: false },
  { id: "L1-L2", levels: ["L1", "L2"] as ("L1" | "L2")[], strategy: false },
  { id: "L1-L2-L3", levels: ["L1", "L2"] as ("L1" | "L2")[], strategy: true },
];
export interface EvaluationRow {
  caseId: string; mode: string; scenario: string;
  status: "completed" | "failed";
  actions: number; modelCalls: number; elapsedMs: number;
  discovered: boolean; reproduced: boolean; gameTerminated: boolean;
  recoveryEvents: { L1: number; L2: number; L3: number };
  error: string | null;
}
export async function evaluateSGLang(
  root: string, options?: ModelOptions, repeats = 1, runsDir?: string,
): Promise<{ directory: string; status: "blocked" | "completed"; rows: EvaluationRow[] }> {
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 3) throw new Error("INVALID_EVAL_REPEATS");
  const directory = join(runsRoot(root, runsDir), `sglang-eval-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const protocol = {
    version: "0.1", registeredAt: new Date().toISOString(),
    target: "grid-test-fixture; not user's real art/game",
    scenarios: ["duplicate-reward", "blocked-route"], modes: modes.map(mode => mode.id), repeats,
    budgetPerCase: { maxActions: 40, maxModelCalls: 40, maxMs: 120000 },
    sampleType: "repeated-model-runs; game RNG not applicable",
    completionRule: "record all planned cases, failures and truncations; no fallback model",
    limitations: [
      "默认 8 次启动，仅探索性对照，不能推断普遍提升。",
      "未触发恢复层级就是未观察到，不能为了展示注入假故障后冒充自然发现。",
      "L3 是受限反馈和独立新轮次；触发事件不证明反思有效。",
      "L3 组预留分轮预算，结果受轮次安排影响，不是纯模型反思因果证明。",
      "画面风格不在此实验中修改；测试夹具不代表真实游戏。",
    ],
  };
  await writeFile(join(directory, "protocol.json"), JSON.stringify(protocol, null, 2), { flag: "wx" });
  const preflight = await checkSGLang(options);
  await writeFile(join(directory, "preflight.json"), JSON.stringify(preflight, null, 2), { flag: "wx" });
  if (preflight.status !== "ready" || !options) {
    await writeFile(join(directory, "report.md"),
      "# SGLang 实测阻塞\n\n未运行任何自主探索或恢复对照。\n\n"
      + preflight.checks.filter(check => !check.passed).map(check => `- ${check.id}: ${check.error}`).join("\n")
      + "\n\n没有用基线、预录回答或测试替身替代真实服务。\n", { flag: "wx" });
    return { directory, status: "blocked", rows: [] };
  }
  const build = await modelBuildHash(root);
  const buildInfo = await collectBuildInfo(root, { input: "scripted" });
  const rows: EvaluationRow[] = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const scenario of protocol.scenarios) {
      for (const mode of modes) {
        const caseId = `${scenario}-${mode.id}-${repeat + 1}`;
        const caseDirectory = join(directory, caseId);
        await mkdir(caseDirectory);
        const audit: ModelCallAudit[] = [];
        const client = new LocalModelClient({ ...options, onAudit: async event => {
          audit.push(event);
          await appendFile(join(caseDirectory, "model-calls.jsonl"), JSON.stringify(event) + "\n");
          await options.onAudit?.(event);
        } });
        const started = Date.now();
        const row: EvaluationRow = {
          caseId, mode: mode.id, scenario, status: "failed", actions: 0, modelCalls: 0, elapsedMs: 0,
          discovered: false, reproduced: false, gameTerminated: false, recoveryEvents: { L1: 0, L2: 0, L3: 0 }, error: null,
        };
        await appendFile(join(directory, "started.jsonl"), JSON.stringify({ caseId, at: new Date().toISOString() }) + "\n");
        try {
          const campaign = await runCampaign(createInitialState(scenario as "duplicate-reward" | "blocked-route"), client, {
            ...protocol.budgetPerCase, recovery: mode.levels.length > 0,
            recoveryLevels: mode.levels, strategyRecovery: mode.strategy,
            onEpisode: async (episode, index) => {
              await writeArtifact(join(caseDirectory, `episode-${index + 1}`), episode, build, buildInfo);
            },
          });
          row.status = campaign.episodes.some(episode => episode.status === "ENVIRONMENT_FAILURE") ? "failed" : "completed";
          row.actions = campaign.episodes.reduce((sum, episode) => sum + episode.steps.length, 0);
          row.modelCalls = campaign.episodes.reduce((sum, episode) => sum + episode.modelCalls, 0);
          row.discovered = campaign.episodes.some(episode => episode.status === "DEFECT_CONFIRMED");
          row.gameTerminated = campaign.episodes.some(episode => episode.status === "GAME_TERMINATED");
          row.reproduced = campaign.episodes.some(episode => episode.status === "DEFECT_CONFIRMED" && replay(episode).reproduced);
          for (const event of [...campaign.episodes.flatMap(episode => episode.recoveries), ...campaign.strategyEvents]) {
            row.recoveryEvents[event.level]++;
          }
          row.error = campaign.episodes.find(episode => episode.error)?.error ?? null;
          await writeFile(join(caseDirectory, "strategy-events.json"), JSON.stringify(campaign.strategyEvents, null, 2), { flag: "wx" });
        } catch (error) {
          // 只回传安全错误码：不把服务返回或堆栈写进报告，但要能分辨失败类别。
          row.error = error instanceof Error && /^[A-Z][A-Z0-9_]{0,100}$/.test(error.message)
            ? error.message : "EVALUATION_CASE_FAILED";
        }
        row.modelCalls = Math.max(row.modelCalls, audit.length);
        row.elapsedMs = Date.now() - started;
        rows.push(row);
        await appendFile(join(directory, "results.jsonl"), JSON.stringify(row) + "\n");
      }
    }
  }
  const lines = ["# SGLang 自主发现与恢复对照", "",
    "仅报告本轮观察，不将触发恢复等同于效果改善；硬件未独立验证。", "",
    "| 场景 | 模式 | 状态 | 动作 | 调用 | 发现/复现 | L1/L2/L3 | 耗时 ms |",
    "|---|---|---|---:|---:|---|---|---:|",
    ...rows.map(row => `| ${row.scenario} | ${row.mode} | ${row.status} | ${row.actions} | ${row.modelCalls} | ${row.discovered}/${row.reproduced} | ${row.recoveryEvents.L1}/${row.recoveryEvents.L2}/${row.recoveryEvents.L3} | ${row.elapsedMs} |`),
    "", "## 限制", ...protocol.limitations.map(item => `- ${item}`)];
  await writeFile(join(directory, "report.md"), lines.join("\n"), { flag: "wx" });
  return { directory, status: "completed", rows };
}
