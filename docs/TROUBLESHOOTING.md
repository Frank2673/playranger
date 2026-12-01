# 故障排查（PlayRanger v0.1）

先跑这两条，多数问题能直接定位：

```powershell
npm run cli -- doctor
npm run cli -- errors
```

`doctor` 显示能力边界与当前配置；`errors` 列出每个错误码的「下一步做什么」。

---

## 1. 中文显示乱码、两行粘连

**现象**：`✔ 发现缺陷` 变成乱码，或 `规则含义…` 与下一行挤在一起。
**原因**：控制台代码页不是 UTF-8（Windows 默认 936/GBK），子进程的 UTF-8 字节被按 GBK 解码。

CLI 在交互终端里会自动 `chcp 65001`；如果仍乱码，多半是 **PowerShell 5.1 缓存了输出编码**：

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
```

永久生效（写进 profile，下次开窗口起效）：

```powershell
Add-Content $PROFILE '[Console]::OutputEncoding = [Text.Encoding]::UTF8'
```

也可以直接打开 `runs\` 下的 `.md` / `.json`（始终是 UTF-8）。

---

## 2. 敲 `playranger` 跑的不是这个工具

**现象**：`playranger --version` 输出 `PlayRanger v0.1.0`，但命令列表、参数都不同。
**原因**：本机已有一个 **Python 版 `playranger`**（miniforge），且它在 PATH 里排前面。

修复：统一使用本工具的别名：

```powershell
playranger-cli --version
```

---

## 3. `npm i -g` 报 `EPERM: mkdir 'D:\home'`

**现象**：在 D 盘目录安装全局包失败，路径里出现 `D:\home`。
**原因**：`~/.npmrc` 里的 `prefix` 是**无盘符**路径（如 `/home/you/.npm-global`），从 D 盘执行时被解析成 `D:\home\...`。

```powershell
npm config get prefix
npm config set prefix "C:\home\hr173\.npm-global" --location=user
```

改成带盘符的绝对路径后，在任意盘都能装。

---

## 4. 全局安装后命令起不来 / `ERR_MODULE_NOT_FOUND`

**现象**：`playranger-cli --version` 直接抛模块找不到。
**原因**：新版 npm 默认拦截依赖的安装脚本，`tsx` 依赖的 `esbuild` 没装好。

```powershell
npm i -g .\playranger-0.1.0.tgz --allow-scripts=esbuild
```

---

## 5. `l6` / `capture-visual` 报 `PLAYWRIGHT_NOT_INSTALLED`

**原因**：这两个命令需要浏览器；Playwright 是 devDependency，全局安装包里通常没有。

```powershell
npm i -D @playwright/test
npx playwright install chromium
```

本机已有 Edge 时，免下载的替代方案：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL='msedge'
```

---

## 6. 模型相关

| 错误码 | 处理 |
|---|---|
| `MODEL_NOT_CONFIGURED` | 设 `PLAYRANGER_MODEL_URL` 与 `PLAYRANGER_MODEL`（**只走环境变量**，不写配置文件） |
| `REMOTE_MODEL_REQUIRES_EXPLICIT_CONSENT` | 远程模型需 `PLAYRANGER_ALLOW_REMOTE=1`，并确认数据授权 |
| `REMOTE_MODEL_REQUIRES_TLS` | 远程必须 `https://` |
| `MODEL_BASE_MUST_END_WITH_V1` | base URL 以 `/v1` 结尾 |
| `REQUESTED_MODEL_NOT_SERVED` | 用 `npm run cli -- preflight` 核对服务上真实加载的 model id |

配置好后先自检，再看真实实验：

```powershell
npm run cli -- preflight
```

---

## 7. 证据包相关的报错

| 错误码 | 含义 | 处理 |
|---|---|---|
| `BUILD_MISMATCH` | 证据包与当前代码不一致 | 用当前构建重新生成证据（`npm run cli -- explore`） |
| `ARTIFACT_HASH_MISMATCH` | 文件被改动过 | 重新生成，不要手改 `result.json` |
| `INVALID_FILE_INDEX` | manifest 索引与包不一致 | 重新生成 |
| `INPUT_NOT_FOUND` | 路径不存在 | 检查 `--case` 指向 `runs\case-*` |
| `PATH_OUTSIDE_RUNS` | 路径越界 | 只能引用 `runs\` 内的文件 |

---

## 8. `repair` 说 `REPRODUCIBLE_DEFECT_REQUIRED`

`repair` 只接受**可复现**的缺陷证据。先确认回放能复现：

```powershell
npm run cli -- explore --provider baseline
npm run cli -- replay --case runs/case-<实际ID>
```

只有当 `reproduced=true` 时才能修复；修复结果永远是 `PATCH_VALIDATED_PENDING_REVIEW`（待人工审阅，不自动改你的项目）。

---

## 9. 配置不生效 / `INVALID_CONFIG`

```powershell
npm run cli -- config
```

它会显示每个字段的值与来源（`cli` / `config` / `default`）。
`INVALID_CONFIG` 表示字段非法（未知字段或越界值）；`INVALID_CONFIG_JSON` 表示文件不是合法 JSON。
对照示例文件：

```powershell
Get-Content examples\playrangerrc.example.json
```

---

## 10. `l6` 连不上本机游戏

**原因**：需要先有一个静态服务在跑，且 URL 指向它。

```powershell
# 终端 A（保持不关）
cd <WebGL项目根目录>
powershell -NoProfile -ExecutionPolicy Bypass -File build_notes\delivery\serve_webgl.ps1

# 终端 B
npm run cli -- l6 --url http://127.0.0.1:8170/
```

端口被占用时，改服务端口并把 `--url` 一起改。

---

## 11. CLI 变慢 / 启动要好几秒

```powershell
npm run perf
```

正常基线：`doctor` ≈ 0.7s、`list` ≈ 0.9s（预算各 2.5s）。
如果明显超标，先怀疑有重型依赖被拖进启动图（`tests/imports.test.ts` 会直接判红）。

---

## 12. `runs\` 越来越大

```powershell
npm run cli -- clean                  # 只预览
npm run cli -- clean --days 7 --yes   # 真正删除（保留最新 5 个）
```

---

## 13. 提交前自检

```powershell
npm run check              # typecheck → test → build
npm run check -- --archive # 成功也留证据到 runs\check-<stamp>\
npm run docs:check         # 文档里的命令是否存在
```

---

## 14. 文档被误删 / 被覆盖

**症状**：设计稿或说明文档突然不见了，或者内容变回旧版本。

**先别重建**。保护库（`.playraanger-local\`）里通常有上一版，`clean` 也不会删它。

### 第一步：确认保护库里有没有

```powershell
npm run cli -- docs-history --project-id <你的项目ID> --project-root .
```

看到 `snapshotId` 列表就说明有底。**只有快照过的文件才能找回**——没快照过的，工具也确实没有。

### 第二步：恢复到最后一次快照（误删/被覆盖用这个）

```powershell
# 只导出副本，先看看内容对不对（不动原文件）
npm run cli -- memory-undo --project-id <id> --project-root . --files docs/your.md --to latest

# 确认无误再写回
npm run cli -- memory-undo --project-id <id> --project-root . --files docs/your.md --to latest --apply
```

`--to latest` = 回到"最后一次快照"的内容；`--to parent`（默认）= 撤销上次确认的改动、退回上一个版本。**两者别混**：文件被删时用 `latest`。

### 第三步：想边改边被提醒

```powershell
npm run cli -- memory-watch --project-id <id> --project-root . --files docs/your.md --seconds 30
```

有删除/覆盖时会立刻打出 `[watch] DELETED …`，**只提醒、不自动改文件**。加 `--once` 变成一次性检查（适合放进提交前脚本）。

### 为什么 `--apply` 会被拒绝

| 输出 | 含义 | 处理 |
|---|---|---|
| `CHANGED_SINCE_SNAPSHOT` | 快照之后文件又被改过 | 先 `--to latest` 导出副本对比，别直接覆盖 |
| `ADDED_SINCE_PARENT` | 这文件在上一版里没有（是后加的） | 不会自动删除；确需删请手工 |
| `CHANGED_DURING_UNDO` | 写回前一刻又被改动 | 再执行一次，或先停掉编辑器自动保存 |
| `ALREADY_AT_LATEST` | 内容已经就是最后一版 | 无需操作 |

### 清理保护库

```powershell
npm run cli -- memory-gc --project-id <id> --project-root . --keep 20   # 预览
npm run cli -- memory-gc --project-id <id> --project-root . --keep 20 --yes
```

**永远保留最新 20 份**，只删没有任何快照引用的对象；默认 dry-run。

**注意**：保护库是**同盘本地**的，不防磁盘损坏、不防整机丢失，也不是 Git（没有分支/合并/远端）。重要项目请另外做异地备份。
