import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const DEFAULT_RUNS_DIR = "runs";

/** 产物根目录：`<root>/<runsDir>`，未配置时 `<root>/runs`。 */
export function runsRoot(root: string, runsDir?: string): string {
  const name = runsDir && runsDir.trim() !== "" ? runsDir : DEFAULT_RUNS_DIR;
  if (!isSafeRunsDir(name)) throw new Error("RUNS_DIR_MUST_STAY_INSIDE_ROOT");
  return join(root, name);
}

/**
 * 断言 target 落在 base 之内（用于自定义 runsDir 与删除前的越界防护）。
 * base 与 target 相等时视为越界（调用方应传子路径）。
 */
export function assertInside(base: string, target: string): void {
  const rel = relative(resolve(base), resolve(target));
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("PATH_OUTSIDE_RUNS");
  }
}

/** runsDir 必须是仓库内的相对目录（挡住绝对路径与 `..`）。 */
export function isSafeRunsDir(value: string): boolean {
  if (value.trim() === "" || isAbsolute(value)) return false;
  if (/[<>:"|?*\x00]/.test(value)) return false;
  return !value.split(/[\\/]+/).some(segment => !segment || segment === ".." || segment.startsWith("."));
}
