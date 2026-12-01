import { execFileSync } from "node:child_process";

let utf8Ready: boolean | undefined;

/**
 * Windows 控制台默认代码页常常是 936(GBK)，子进程输出的 UTF-8 中文会变成乱码，
 * 甚至吃掉换行让两行粘在一起。这里在 CLI 启动时**一次性**切到 65001。
 *
 * 边界：
 * - 只在 Windows + stdout 是 TTY 时执行（管道/CI 不动用户环境）；
 * - `PLAYRANGER_NO_UTF8=1` 可关闭；
 * - PowerShell 5.1 会把 `[Console]::OutputEncoding` 缓存在启动时，chcp 之后仍可能按旧编码解码，
 *   这种情况下下面的 hint 会兜底提示用户手动设置。
 */
export function ensureUtf8Console(): boolean {
  if (utf8Ready !== undefined) return utf8Ready;
  if (process.platform !== "win32") { utf8Ready = true; return utf8Ready; }
  if (process.env.PLAYRANGER_NO_UTF8 === "1") { utf8Ready = false; return utf8Ready; }
  if (!process.stdout.isTTY) { utf8Ready = true; return utf8Ready; }
  try {
    const current = execFileSync("chcp.com", [], { encoding: "utf8", timeout: 2000 });
    if (!/\b65001\b/.test(current)) {
      execFileSync("chcp.com", ["65001"], { stdio: "ignore", timeout: 2000 });
    }
    utf8Ready = true;
  } catch {
    utf8Ready = false;
  }
  return utf8Ready;
}

/** 仍可能乱码时的兜底提示（非 TTY、或 chcp 不可用、或用户显式关闭时给出）。 */
export function encodingHint(): string | null {
  if (process.platform !== "win32" || !process.stdout.isTTY) return null;
  if (process.env.PLAYRANGER_NO_UTF8 === "1") {
    return '[hint] 已按 PLAYRANGER_NO_UTF8=1 跳过 UTF-8 切换；若中文乱码请手动 "chcp 65001"。';
  }
  try {
    const output = execFileSync("chcp.com", [], { encoding: "utf8", timeout: 2000 });
    if (/\b65001\b/.test(output)) return null;
  } catch {
    // 读不到代码页时按需提示
  }
  return '[hint] 当前控制台代码页不是 UTF-8，中文可能显示为乱码：先执行 "chcp 65001"，'
    + "或直接打开 runs\\ 下的 UTF-8 文件（report.md / result.json）。";
}
