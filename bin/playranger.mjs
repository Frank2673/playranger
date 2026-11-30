#!/usr/bin/env node
/**
 * `playranger` 可执行入口（11-17）。
 *
 * 本包以 TypeScript 源码发布（`tsx` 作为运行时依赖），所以这里只做一件事：
 * 用包内自带的 tsx 启动 `packages/runner/src/cli.ts`，并把退出码原样传回。
 * 不下载东西、不从 PATH 猜 tsx，缺依赖时给明确错误码。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(packageRoot, "packages", "runner", "src", "cli.ts");
const tsx = join(packageRoot, "node_modules", "tsx", "dist", "cli.mjs");

if (!existsSync(cli)) {
  console.error("PLAYRANGER_CLI_MISSING: packages/runner/src/cli.ts 不在包内，请重新安装");
  process.exit(1);
}
if (!existsSync(tsx)) {
  console.error("PLAYRANGER_TSX_MISSING: 包内没有 tsx（它应当是 dependencies 而不是 devDependencies）");
  process.exit(1);
}

const child = spawn(process.execPath, [tsx, cli, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
});
child.on("error", error => {
  console.error(`PLAYRANGER_SPAWN_FAILED: ${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`PLAYRANGER_TERMINATED: ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
