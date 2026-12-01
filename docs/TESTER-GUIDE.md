# PlayRanger 第一版实测指南（v0.1.0）

目标：**10 分钟内**判断这个工具「能不能跑、跑出来的东西看不看得懂、值不值得继续投入」。
不需要配模型、不需要 Unity、不需要微信开发者工具。

## 0. 准备（一次）

```powershell
cd "D:\ai_project\Codex workspace\playranger"
node -v                 # 需要 >= 24
npm ci --ignore-scripts
npm run check           # typecheck + 单测 + 构建，约 15 秒
```

期望：`npm run check` 最后打印 `built in ...`，且前面没有 FAIL。

## 1. 一条命令看全貌（最重要）

```powershell
npm run demo
```

期望输出（字段含义）：

| 字段 | 期望值 | 说明 |
|---|---|---|
| `status` | `DEFECT_CONFIRMED` | 规则基线发现了预置缺陷 |
| `actions` | `4` | 只用了 4 个动作就复现 |
| `violations` | `1` | 违规断言数 |
| `violatedRules` | `["chest.reward.once"]` | 哪条规则被违反 |
| `replay.reproduced` | `true` | 固定动作回放能复现 |
| `repair.status` | `PATCH_VALIDATED_PENDING_REVIEW` | 受限修复通过验收，**仍需人工审阅** |
| `case` / `repair.patch` | `runs\case-...` / `runs\repair-...` | 证据与补丁位置 |

耗时约 1.5–3 秒。退出码 0。

> 这一步就是工具的最小价值闭环：**发现 → 复现 → 证据 → 受限修复**。

## 2. 看证据长什么样

```powershell
npm run list                      # 最近 10 个 runs（类型/状态/动作数）
npm run cli -- report --case <上一步的 case 路径>
```

期望报告含四节：`结论` / `证据` / `限制` / `未知（未验证）`。
重点看「结论」是否只说事实（状态、违规规则、执行源），以及「未知」有没有把没测的东西写清楚。

## 3. 换一个地图再跑

```powershell
npm run cli -- explore --provider baseline --game grid-maze
npm run cli -- replay --case <上面输出的 directory>
```

期望：`DEFECT_CONFIRMED`，`replay.reproduced = true`（证明 runner 不绑定单一地图）。

## 4. 证据能不能复现

```powershell
npm run cli -- determinism
```

期望：`deterministic: true`、`artifactIdentical: true`、`leaks: []`、退出码 0。
这一步同时检查：两次跑出的内容摘要一致、证据文件字节一致、证据里没有本机路径/密钥样式。

## 5. 能力边界（别被吹牛骗）

```powershell
npm run cli -- doctor
```

重点看：`modelConfigured: false`、`dgxVerified: false`、`games`、`capabilities.repairable`。
这些为 false 时，工具**不会**声称有 AI 效果。

## 6.（可选）对真实 WebGL 构建跑一次

需要：本地 WebGL 构建目录有产物 + 8170 静态服务在跑。

```powershell
# 终端 A：起服务（保持不关）
cd <WebGL项目根目录>
powershell -NoProfile -ExecutionPolicy Bypass -File build_notes\delivery\serve_webgl.ps1

# 终端 B：跑 L6
cd "D:\ai_project\Codex workspace\playranger"
$env:PLAYRANGER_BROWSER_CHANNEL='msedge'
npm run cli -- l6 --url http://127.0.0.1:8170/
```

期望：`success=true`、`trap=true`、`pageErrors=0`、`failedRequests=0`；
`consoleErrors` 可能为 2（`/TemplateData/favicon.ico` 404，装饰性缺失，不影响玩法）。

## 反馈清单（请按这个格式回我）

1. 哪一步**卡住**或超时了？贴命令 + 最后 20 行输出。
2. 哪条输出**看不懂**？（字段名 / 中文说明）
3. 哪个错误**没有解释**？（错误码原文即可）
4. 你希望第一版**多一个什么动作**最省时间？
5. `demo` 的耗时、`npm run check` 的耗时。

## 已知不做的能力（不要在实测里期待）

- 真实模型 / VLM：没配凭据时全部 blocked，不会用替身冒充。
- 任意代码修复：修复只接受固定配方，且结果永远是「待人工审阅」。
- 第二品类游戏：当前只支持同一状态契约下的地图（`grid-fixture` / `grid-maze`）。
- 自动化美术改动：`check-change` 只是提案闸门，不写真实项目。

## 输出怎么看（2026-11-16 起）

`demo` / `determinism` / `list` 现在**先打人话、再打 JSON**：

```text
✔ 发现缺陷：chest.reward.once
  凭什么算数：1 条断言失败；固定动作回放 reproduced=true
  修复验证：PATCH_VALIDATED_PENDING_REVIEW（隔离目录里跑了同一套验收，没有改你的项目）
  证据：...\runs\case-...
```

- 想只拿 JSON（脚本 / CI）：加 `--json`，例如 `npm run cli -- demo --json`。
- 中文显示成乱码：这是控制台代码页不是 UTF-8。先执行 `chcp 65001`，或直接打开
  `runs\<产物>\report.md`（UTF-8 文件，永远正常）。CLI 检测到这种情况也会打一条 `[hint]`。
- 人话只做转述：任何一条结论都能在 `result.json` / `report.json` 里核对。

> 11-16b 起 `explore` / `campaign` / `tune` 也先打人话；`--json` 对它们同样生效。

### 中文乱码的最终修法（11-16c）

CLI 启动时会在 Windows 交互终端里自动执行一次 `chcp 65001`（非 TTY、或设置 `PLAYRANGER_NO_UTF8=1` 时不执行）。

如果**仍然**乱码或两行粘连，说明当前是 **PowerShell 5.1**：它在启动时缓存了输出编码，`chcp` 改不到它。两个办法任选：

```powershell
# 当前窗口临时修
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# 永久写进 profile（下次开窗口生效）
Add-Content $PROFILE '[Console]::OutputEncoding = [Text.Encoding]::UTF8'
```

或直接使用 Windows Terminal / PowerShell 7（默认已 UTF-8）。重定向到文件时输出始终是合法 UTF-8（实测 0 个替换字符）。

## 安装为全局命令（11-17）

```powershell
cd "D:\ai_project\Codex workspace\playranger"
npm pack
npm i -g .\playranger-0.1.0.tgz --allow-scripts=esbuild

playranger-cli --version     # 期望 0.1.0
playranger-cli demo          # 在仓库目录跑，产物落 runs\
```

三个必须知道的点：

- **用 `playranger-cli`**：本机 PATH 里已有一个 Python 版 `playranger`（miniforge），
  `playranger` 会解析到它；本工具同时提供 `playranger-cli` 以避免歧义。
- **必须带 `--allow-scripts=esbuild`**：新版 npm 默认拦截依赖的安装脚本，`tsx` 会因此起不来。
- **产物落点**：在当前目录看起来像本仓库时写当前目录，否则写包安装目录；
  可用 `PLAYRANGER_HOME=<repo>` 显式指定。

卸载：`npm uninstall -g playranger`。

## 本地配置（11-18）

把常用参数写进 `<repo>\.playrangerrc.json`（示例见 `examples\playrangerrc.example.json`）：

```json
{ "game": "grid-maze", "scenario": "normal", "provider": "baseline",
  "budgets": { "maxActions": 20, "maxModelCalls": 0, "maxMs": 60000 } }
```

- 优先级：**CLI 参数 > 配置文件 > 内置默认**；`--game` / `--scenario` / `--provider` 可临时覆盖。
- 看生效值与来源：`npm run cli -- config`（每个字段标明 `cli` / `config` / `default`）。
- 配错不会静默回落：坏 JSON 报 `INVALID_CONFIG_JSON`，未知字段或越界预算报 `INVALID_CONFIG`。
- 换配置文件位置：`$env:PLAYRANGER_CONFIG='D:\path\pr.json'`。
- `.playrangerrc.json` 已加入 `.gitignore`（本地偏好，不入库）。

## 产物目录与清理（11-19）

- 自定义产物目录：`.playrangerrc.json` 加 `"runsDir": "runs-dev"`（只接受仓库内相对路径；
  绝对路径与 `..` 会被 `INVALID_CONFIG` 拒绝）。
- 重建索引：`npm run cli -- list --rebuild` → 写 `runs\index.json`（全量，不受 `--limit` 影响）。
- 清理旧产物：`npm run cli -- clean` 只预览；`clean --days 7 --keep 5 --yes` 才真正删除，
  且永远保留最新 5 个目录。

```powershell
npm run cli -- clean                  # 预览：列出候选与占用
npm run cli -- clean --days 0         # 预览全部（除最新 5 个）
npm run cli -- clean --yes            # 执行删除
```

## 出错时怎么读（11-20）

每个错误都会给两行：**错误码 + 下一步做什么**。

```text
错误：UNKNOWN_GAME
下一步：运行 `npm run cli -- doctor` 查看已注册的 games（grid-fixture / grid-maze）。
```

- 想看全部错误码：`npm run cli -- errors`（`--json` 给机器读）。
- 想定位代码位置：加 `--verbose` 打印堆栈；非安全消息（可能夹带服务返回）不会外显原文。
- 错误码表与代码由测试绑定：新增错误码不登记提示，`npm test` 会失败。

## 唯一验证入口（11-21）

```powershell
npm run check              # typecheck → test → build；成功不落盘
npm run check -- --archive # 成功也归档到 runs\check-<stamp>\
```

- 失败时自动写 `runs\check-<stamp>\`：`typecheck.log` / `test.log` / `build.log` + `meta.json`
  （node 版本、平台、逐步 exit 与耗时），并在终端打印失败步骤的最后 25 行。
- `test:e2e` 需要浏览器，不在默认门里；真机构建验证仍用 `playranger-cli l6 --url …`。
- `l6` / `capture-visual` / `evaluate-model` 现在也跟随 `runsDir` 配置。

## 参数与输入的负例（11-22）

- 参数错误不再崩栈：未知选项 → `UNKNOWN_OPTION`，非法取值（如 `--days -1`）→ `INVALID_ARGUMENT_VALUE`，
  重复标量参数（`--limit 3 --limit 5`）→ `INVALID_DUPLICATE_FLAG`。
- 输入文件错误分流：坏/空 JSON → `INVALID_JSON_INPUT`；文件不存在 → `INPUT_NOT_FOUND`；
  超过 256KB → `JSON_INPUT_TOO_LARGE`；路径越界 → `PATH_OUTSIDE_RUNS`（不存在的越界路径也判越界）。
- 全部错误都保持「错误 + 下一步」两行，且不会把文件内容/服务返回打进终端。
- 负例矩阵见 `tests/cli-negative.test.ts`（真实 spawn CLI，10 项）。

## 冷启动与启动图（11-23）

```powershell
npm run perf     # doctor / list 各 3 次取中位数；超预算退出码 1
```

- 实测基线：`doctor` 中位数 **703ms**、`list --limit 1` **863ms**（预算各 2500ms，约 3 倍余量）。
- `demo` 只作为信息项测一次（约 1.5s，含探索+回放+修复），不参与判定，避免污染 `runs/`。
- 比计时更硬的护栏是启动图：`tests/imports.test.ts` 从 `cli.ts` 做传递闭包，
  断言运行期依赖里没有 Phaser / Vite / Lucide，且 Playwright 只能以 `await import()` 出现。
