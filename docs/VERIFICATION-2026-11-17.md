# 2026-11-17 验证记录（安装与分发）

## 真正运行的命令与结果

0. `npm install --package-lock-only --ignore-scripts`：同步 lockfile（tsx 从 dev 移到 dependencies）。
1. `npm run typecheck` / `npm test`：通过；**18 文件 / 93 项**。
2. `npm pack`：`playranger-0.1.0.tgz`，**70 文件 / 98.9 kB（打包）/ 277.8 kB（解包）**。
3. `npm i -g .\playranger-0.1.0.tgz --allow-scripts=esbuild`：成功；生成
   `playranger` / `playranger-cli` 两套 shim（`.cmd` / `.ps1`）。
4. `playranger-cli --version` → `0.1.0`，退出码 0。
5. 仓库目录 `playranger-cli demo` → 人话摘要正常，`runs\case-*` 计数 +1。
6. `playranger-cli l6 --url http://127.0.0.1:8170/`（全局包无 Playwright）→ 输出
   `PLAYWRIGHT_NOT_INSTALLED`，退出码非 0，无堆栈泄漏。
7. `$env:PLAYRANGER_HOME='D:\ai_project\Codex workspace\playranger'` + 在 `%TEMP%` 运行
   `playranger-cli doctor` → `"root"` 指向仓库。

## 修复的缺陷（三个，均为实测暴露）

| 缺陷 | 现象 | 修法 |
|---|---|---|
| `~/.npmrc` 的 prefix 无盘符 | 从 D: 盘安装 → `EPERM: mkdir 'D:\home'` | 显式写 `C:\home\hr173\.npm-global` |
| bin 名与 Python 版 `playranger` 撞车 | `playranger` 解析到 miniforge 的 exe | 增加 `playranger-cli` 别名并统一用它 |
| `@playwright/test` 静态导入 | 全局包启动即 `ERR_MODULE_NOT_FOUND` | 改惰性加载 + `PLAYWRIGHT_NOT_INSTALLED` |

## 解释限制

全局安装会让这台机器多出 `playranger` / `playranger-cli` 两个 shim（位于
`C:\home\hr173\.npm-global`）。卸载用 `npm uninstall -g playranger`。
本包发布的是 TS 源码 + `tsx` 运行时依赖，**不是**免 Node 的独立可执行文件。
