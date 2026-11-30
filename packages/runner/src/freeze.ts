import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runChecks } from "./check.ts";
import { checkDocs, readOnlySmoke, runDocSmoke } from "./docs-check.ts";
import { loadConfig } from "./config.ts";
import { runsRoot } from "./paths.ts";
import { runPerfGate } from "./perf.ts";

/**
 * 冻结记录生成器（2026-11-25）。
 *
 * 一条命令跑完三道门并落一份「每个数字都带出处」的清单：
 * check（typecheck/test/build）→ perf（冷启动）→ docs（命令一致性 + 只读实跑）。
 * 失败也会写完记录（ok=false），避免"失败时没有证据"。
 */
export interface FreezeResult {
  ok: boolean;
  directory: string;
  version: string;
  gitRev: string | null;
  checks: Awaited<ReturnType<typeof runChecks>>;
  perf: ReturnType<typeof runPerfGate>;
  docFindings: ReturnType<typeof checkDocs>;
  docSmoke: ReturnType<typeof runDocSmoke>;
}

const selfPath = fileURLToPath(import.meta.url);
const projectRoot = join(dirname(selfPath), "../../..");

function gitShortRev(root: string): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: root, encoding: "utf8" });
    const value = out.trim();
    return /^[a-f0-9]{7,40}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-`
    + `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export async function runFreeze(root: string, options: { runsDir?: string } = {}): Promise<FreezeResult> {
  const version = (JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string }).version;
  const gitRev = gitShortRev(root);
  const checks = await runChecks(root, { alwaysArchive: true, runsDir: options.runsDir });
  const perf = runPerfGate(root);
  const docFindings = checkDocs();
  const docSmoke = runDocSmoke();
  const ok = checks.ok && perf.ok && docFindings.length === 0 && docSmoke.every(item => item.status === 0);

  const directory = join(runsRoot(root, options.runsDir), `freeze-${stamp()}`);
  await mkdir(directory, { recursive: true });
  const result: FreezeResult = { ok, directory, version, gitRev, checks, perf, docFindings, docSmoke };
  await writeFile(join(directory, "manifest.json"), JSON.stringify({
    ok, version, gitRev, node: process.version, platform: `${process.platform}-${process.arch}`,
    at: new Date().toISOString(), cwd: root,
    checks: {
      directory: checks.directory,
      steps: checks.steps.map(({ name, exitCode, ms }) => ({ name, exitCode, ms })),
    },
    perf: {
      budgets: { doctorMs: perf.rows[0]?.budgetMs ?? null, listMs: perf.rows[1]?.budgetMs ?? null },
      rows: perf.rows.map(({ label, timesMs, medianMs, p95Ms, overBudget }) =>
        ({ label, timesMs, medianMs, p95Ms, overBudget })),
      demoMs: perf.demo?.timesMs[0] ?? null,
    },
    docs: { findings: docFindings, smoke: docSmoke },
  }, null, 2), { flag: "w" });

  await writeFile(join(directory, "report.md"), freezeMarkdown(result), { flag: "w" });
  return result;
}

function freezeMarkdown(result: FreezeResult): string {
  const lines: string[] = [
    "# PlayRanger 冻结记录", "",
    `- 版本：${result.version}　commit：${result.gitRev ?? "（未提交工作树）"}`,
    `- Node：${process.version}　平台：${process.platform}-${process.arch}`,
    `- 生成时间：${new Date().toISOString()}`,
    `- 结论：**${result.ok ? "PASS" : "FAIL"}**`, "",
    "## 代码门（check）", "",
    "| 步骤 | 结果 | 耗时 |", "|---|---|---:|",
    ...result.checks.steps.map(step =>
      `| ${step.name} | ${step.exitCode === 0 ? "PASS" : `FAIL(${step.exitCode})`} | ${(step.ms / 1000).toFixed(1)}s |`),
    "",
    `证据：\`${result.checks.directory ?? "-"}\``, "",
    "## 冷启动（perf）", "",
    "| 命令 | 三次（ms） | 中位数 | p95 | 预算 | 判定 |", "|---|---|---:|---:|---:|---|",
    ...result.perf.rows.map(row =>
      `| ${row.label} | ${row.timesMs.join(" / ")} | ${row.medianMs} | ${row.p95Ms} | ${row.budgetMs ?? "-"} | ${row.overBudget ? "FAIL" : "PASS"} |`),
    ...(result.perf.demo ? ["", `demo 信息项：${result.perf.demo.timesMs[0]} ms（含探索+回放+修复，不计预算）`] : []),
    "",
    "## 文档校验（docs）", "",
    `- 静态检查：${result.docFindings.length === 0 ? "PASS（0 处不一致）" : `FAIL（${result.docFindings.length} 处）`}`,
    `- 只读实跑：${result.docSmoke.map(item => `${item.args.join(" ")} exit=${item.status}`).join("；")}`,
    "",
    "## 复现", "",
    "```powershell",
    "npm run freeze",
    "```", "",
    "## 已知限制（不在本记录覆盖范围）", "",
    ...knownLimitations.map(item => `- ${item}`), "",
  ];
  return lines.join("\n");
}

export const knownLimitations = [
  "DGX Spark 真机未验证；`preflight` 只核对服务自报接口。",
  "真实 VLM 未配置：`visual-review` 在无凭据时只能给出 blocked 记录，不含视觉结论。",
  "真实模型增益未验证：L1/L2/L3 的对照只来自合成策略（synthetic-*），不是模型效果。",
  "第二品类游戏未支持：状态契约仍是宝箱/钥匙/出口，C 方案（world 判别联合）未做。",
  "`test:e2e` 需要浏览器二进制，不在默认 `check` 门内。",
  "`l6` 需要本机静态服务与 Playwright，属于运行期验证，不在冻结门内。",
  "确定性只承诺同构建、同 Node 版本、同策略。",
];

async function main(): Promise<void> {
  const root = process.cwd();
  let runsDir: string | undefined;
  try {
    runsDir = loadConfig(root).config.runsDir;
  } catch {
    runsDir = undefined;
  }
  const result = await runFreeze(root, { runsDir });
  for (const step of result.checks.steps) {
    console.log(`  ${step.exitCode === 0 ? "PASS" : "FAIL"} check/${step.name} ${(step.ms / 1000).toFixed(1)}s`);
  }
  for (const row of result.perf.rows) {
    console.log(`  ${row.overBudget ? "FAIL" : "PASS"} perf/${row.label} median=${row.medianMs}ms budget=${row.budgetMs}ms`);
  }
  console.log(`  ${result.docFindings.length === 0 ? "PASS" : "FAIL"} docs/static findings=${result.docFindings.length}`);
  console.log(`  ${result.docSmoke.every(item => item.status === 0) ? "PASS" : "FAIL"} docs/smoke (${readOnlySmoke.length} 条)`);
  console.log(result.ok ? "DONE PASS" : "DONE FAIL");
  console.log(`冻结记录：${join(result.directory, "report.md")}`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(selfPath)) {
  await main();
}
