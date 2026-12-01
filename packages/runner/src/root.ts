import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 本包所在目录（源码运行=仓库根；全局安装=node_modules/playranger）。 */
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function isWorkspace(candidate: string): boolean {
  return ["package.json", "fixtures", "apps/grid-game", "packages/runner"]
    .every(name => existsSync(join(candidate, name)));
}

/**
 * 解析工具根目录（决定 runs/ 与 fixtures/ 写在哪）。
 *
 * 优先：PLAYRANGER_HOME → 当前工作目录（看起来像本仓库）→ 包安装目录。
 * 这样 `npm i -g` 之后在任何 checkout 里运行，产物仍落在该 checkout，而不是 node_modules 里。
 */
export function resolveRoot(): string {
  const fromEnv = process.env.PLAYRANGER_HOME;
  if (fromEnv && fromEnv.trim() !== "") return resolve(fromEnv);
  const cwd = process.cwd();
  if (isWorkspace(cwd)) return cwd;
  return packageRoot;
}

export { packageRoot };
