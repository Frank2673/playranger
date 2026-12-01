import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.ts";
import { runsRoot } from "./paths.ts";

export interface CheckStep {
  name: string;
  command: string;
}

export interface StepResult {
  name: string;
  command: string;
  exitCode: number;
  ms: number;
  output: string;
}

export interface CheckResult {
  ok: boolean;
  steps: StepResult[];
  /** 失败（或 alwaysArchive）时归档目录；成功且不归档时为 null。 */
  directory: string | null;
}

export const defaultCheckSteps: CheckStep[] = [
  { name: "typecheck", command: "npm run typecheck" },
  { name: "test", command: "npm test" },
  { name: "build", command: "npm run build" },
  // 只读校验固化用例（不开浏览器）：文件在不在、能不能解析、id 与内容摘要是否一致。
  { name: "promoted", command: "npm run cli -- repro verify-promoted" },
];

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-`
    + `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/**
 * 唯一验证入口（11-21）：串行跑 typecheck → test → build。
 * 失败时把每一步的完整输出与版本信息写进 `<runs>/check-<stamp>/`，
 * 成功只打印摘要（不污染 runs）。
 */
export async function runChecks(
  root: string,
  options: { runsDir?: string; steps?: CheckStep[]; alwaysArchive?: boolean } = {},
): Promise<CheckResult> {
  const steps = options.steps ?? defaultCheckSteps;
  const results: StepResult[] = [];
  for (const step of steps) {
    const started = Date.now();
    const run = spawnSync(step.command, {
      cwd: root, shell: true, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    });
    results.push({
      name: step.name, command: step.command,
      exitCode: run.status ?? 1, ms: Date.now() - started,
      output: `${run.stdout ?? ""}${run.stderr ?? ""}`,
    });
  }
  const ok = results.every(item => item.exitCode === 0);
  if (ok && !options.alwaysArchive) return { ok, steps: results, directory: null };

  const directory = join(runsRoot(root, options.runsDir), `check-${stamp()}`);
  await mkdir(directory, { recursive: true });
  for (const step of results) {
    await writeFile(join(directory, `${step.name}.log`), step.output, { flag: "w" });
  }
  await writeFile(join(directory, "meta.json"), JSON.stringify({
    ok, node: process.version, platform: `${process.platform}-${process.arch}`,
    cwd: root, at: new Date().toISOString(),
    steps: results.map(({ name, command, exitCode, ms }) => ({ name, command, exitCode, ms })),
  }, null, 2), { flag: "w" });
  return { ok, steps: results, directory };
}

async function main(): Promise<void> {
  const root = process.cwd();
  let runsDir: string | undefined;
  try {
    runsDir = loadConfig(root).config.runsDir;
  } catch {
    // 配置坏了也要能跑 check：回落默认目录，由 typecheck/test 自己去发现配置问题。
    runsDir = undefined;
  }
  const alwaysArchive = process.argv.includes("--archive");
  console.log("# PlayRanger check（typecheck → test → build → promoted）");
  const result = await runChecks(root, { runsDir, alwaysArchive });
  result.steps.forEach((step, index) => {
    const mark = step.exitCode === 0 ? "PASS" : "FAIL";
    console.log(`  ${index + 1}/${result.steps.length} ${mark} ${step.name.padEnd(10)} ${(step.ms / 1000).toFixed(1)}s`);
  });
  if (result.ok) {
    console.log("DONE PASS");
    if (result.directory) console.log(`证据：${result.directory}`);
    return;
  }
  console.log("DONE FAIL");
  console.log(`证据：${result.directory}`);
  for (const step of result.steps.filter(item => item.exitCode !== 0)) {
    console.log(`\n--- ${step.name}（exit=${step.exitCode}，完整输出见 ${join(result.directory!, `${step.name}.log`)}）---`);
    console.log(step.output.trimEnd().split(/\r?\n/).slice(-25).join("\n"));
  }
  process.exitCode = 1;
}

export function isCheckEntry(moduleUrl: string, argvPath: string | undefined): boolean {
  if (!argvPath) return false;
  try {
    const modulePath = realpathSync(fileURLToPath(moduleUrl));
    const entryPath = realpathSync(argvPath);
    return process.platform === "win32" ? modulePath.toLowerCase() === entryPath.toLowerCase() : modulePath === entryPath;
  } catch { return false; }
}

if (isCheckEntry(import.meta.url, process.argv[1])) {
  await main();
}
