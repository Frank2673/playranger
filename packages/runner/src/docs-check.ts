import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { knownCommands } from "./usage.ts";
import { isCheckEntry } from "./check.ts";

/**
 * 文档命令校验（2026-11-24）。
 *
 * 静态部分：把 README / docs / examples 里 ```powershell|bash|sh 代码块中的
 * `npm run <script>` 与 `npm run cli -- <cmd>` / `playranger-cli <cmd>` 抽出来，
 * 对照 package.json scripts 与 knownCommands。避免"文档写了但命令不存在"。
 *
 * `--exec`：额外真实执行一小份只读命令白名单，证明文档里的示例确实能跑。
 */
export interface DocFinding {
  file: string;
  line: number;
  kind: "unknown-script" | "unknown-command";
  detail: string;
}

const selfPath = fileURLToPath(import.meta.url);
const projectRoot = join(dirname(selfPath), "../../..");
const cliPath = join(projectRoot, "packages", "runner", "src", "cli.ts");

/** 只读、无副作用的命令；`--exec` 只跑这些。 */
export const readOnlySmoke = [
  ["doctor"],
  ["config"],
  ["errors"],
  ["list", "--limit", "1"],
  ["--version"],
  ["--help"],
] as const;

function markdownFiles(): string[] {
  const docsDir = join(projectRoot, "docs");
  const docs = existsSync(docsDir)
    ? readdirSync(docsDir).filter(name => name.endsWith(".md")).map(name => join(docsDir, name))
    : [];
  const fixed = [
    join(projectRoot, "README.md"),
    join(projectRoot, "CHANGELOG.md"),
    join(projectRoot, "examples", "README.md"),
  ];
  return [...fixed, ...docs].filter(candidate => existsSync(candidate));
}

function scripts(): Set<string> {
  const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  return new Set(Object.keys(pkg.scripts ?? {}));
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

export function checkDocs(): DocFinding[] {
  const findings: DocFinding[] = [];
  const availableScripts = scripts();
  const commands = new Set<string>(knownCommands);

  for (const file of markdownFiles()) {
    const text = readFileSync(file, "utf8");
    const blocks = text.matchAll(/```(powershell|ps1|bash|sh|console)?\r?\n([\s\S]*?)```/g);
    for (const block of blocks) {
      const body = block[2] ?? "";
      const offset = block.index ?? 0;
      for (const raw of body.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#") || line.startsWith("//")) continue;

        const runScript = /^npm run ([a-zA-Z0-9:_-]+)/.exec(line);
        if (runScript) {
          const name = runScript[1]!;
          if (!availableScripts.has(name)) {
            findings.push({
              file, line: lineOf(text, offset), kind: "unknown-script",
              detail: `npm run ${name}`,
            });
          }
          const cliCommand = /^npm run cli -- ([a-zA-Z0-9:_-]+)/.exec(line);
          if (cliCommand && !commands.has(cliCommand[1]!)) {
            findings.push({
              file, line: lineOf(text, offset), kind: "unknown-command",
              detail: `npm run cli -- ${cliCommand[1]}`,
            });
          }
          continue;
        }

        const direct = /^(?:playranger-cli|playranger)\s+([a-zA-Z0-9:_-]+)/.exec(line);
        if (direct && !commands.has(direct[1]!) && !direct[1]!.startsWith("-")) {
          findings.push({
            file, line: lineOf(text, offset), kind: "unknown-command",
            detail: `playranger-cli ${direct[1]}`,
          });
        }
      }
    }
  }
  return findings;
}

export function runDocSmoke(): { args: readonly string[]; status: number }[] {
  return readOnlySmoke.map(args => {
    const run = spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
      cwd: projectRoot, encoding: "utf8", timeout: 120_000,
      env: { ...process.env, PLAYRANGER_NO_UTF8: "1" },
    });
    return { args, status: run.status ?? -1 };
  });
}

function main(): void {
  const findings = checkDocs();
  console.log(`# 文档命令校验（${markdownFiles().length} 份）`);
  if (findings.length === 0) {
    console.log("DONE PASS");
  } else {
    for (const finding of findings) {
      console.log(`  FAIL ${resolve(finding.file)}:${finding.line} ${finding.kind} ${finding.detail}`);
    }
    console.log("DONE FAIL");
    process.exitCode = 1;
  }
  if (!process.argv.includes("--exec")) return;
  console.log("# 只读命令实跑");
  for (const item of runDocSmoke()) {
    const mark = item.status === 0 ? "PASS" : "FAIL";
    console.log(`  ${mark} ${item.args.join(" ")} exit=${item.status}`);
    if (item.status !== 0) process.exitCode = 1;
  }
}

if (isCheckEntry(import.meta.url, process.argv[1])) main();
