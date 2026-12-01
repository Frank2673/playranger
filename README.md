---
sdk: docker
deployspec:
  entry_file: Dockerfile
---

# PlayRanger

参赛作品是 **PlayRanger 游戏设计开发自动化测试 Agent**；`playranger` 是当前 npm/目录/命令兼容名。
**Regex Realm 是独立的旧游戏项目，不是本工具，也不作为默认巡检目标。** Grid Lab 是公开测试夹具，不是用户的美术方向。

## Web 共创接入包

从 [外部开发者快速开始](docs/WEB-ONBOARDING.md) 跑 `starter → doctor → capture → replay`。使用随包的配色回合样例验证三条路径、坏好构建和本地工单导出；样例不属于客户验收，外部游戏必须另有明确授权。

## 2026-11-30 比赛版本

最新版本新增纯截屏视觉 Agent CLI、校准 OCR / 固定场景识别、安全键鼠执行、分层规划、画面级成功判据和标准证据报告，并保留真实 VLM 截图审查、反思/聚类/回归基线、3D 大白体验面和 Docker 部署。三组真实浏览器验收为正常奖励 PASS、重复奖励 FAIL、路径受阻 INCONCLUSIVE；公开入口为 `/visual-agent.html`。说明与证据边界见 [本轮创作手记](docs/MODELSCOPE-CREATION-NOTE-2026-11-29.md)；历史文档不是当前验收结论，以本次 `runs/submission-*/bundle/summary.json` 为准。

在项目目录运行 `npm run submit`。命令依次跑代码门、真实浏览器夹具检查、桌面/移动端端到端测试、十次预置缺陷回放和隔离修复验证，生成逐文件 SHA-256 清单与 `.tar.gz` 提交包。Windows 默认使用已安装的 Edge，不自动安装依赖、不访问第三方游戏、不上传到魔搭。缺依赖/浏览器、测试跳过/失败或源文件变化都会阻断完整打包。**工程门通过不代表真实模型/授权游戏里程碑通过，也不代表满足未核对的比赛规则。**

### 魔搭 Docker 创空间

仓库包含 `Dockerfile`、`nginx.conf` 和 `docker-entrypoint.sh`。公网适配监听 `7860`，Node 控制服务仍仅绑定容器内 `127.0.0.1:4331`，nginx 校验同源请求后转发。本地无 Docker daemon 时只能验证构建脚本与静态配置，不能声称镜像已构建；实际构建和运行结果以创空间部署日志为准。

新增入口：[批量授权链接巡检与三路径模型对照](docs/AUTHORIZED-BATCH-AND-PILOT.md)。`npm run batch` 支持链接批量导入与逐目标授权门禁，仅对合成测试环境做受限页面/静态资源检查；`npm run pilot` 对显式本机状态桥执行三路径等预算对照。没有第三方授权或真实服务时输出阻断，不拿夹具替代实测。

本轮实际审查与新增能力见 [2026-11-10 项目审查](docs/AUDIT-2026-11-10.md)、
[真实诉求与付费研究](docs/RESEARCH-2026-11-10.md)、[巡检与本地文档保护](docs/PATROL-AND-VAULT.md)、
[资产真值与精确指向](docs/ASSET-TRUTH.md)、[覆盖率账本与影响图](docs/COVERAGE-AND-IMPACT.md)、
[静态看板（含账本 v2：运行身份 / 项目·构建过滤 / 基线比较）](docs/DASHBOARD.md)、
[审查台（一条缺陷的人机审查全链路）](docs/REVIEW-BENCH.md)、[全链路提示词工程](docs/PROMPT-CHAIN.md)、
[配置规范（三类设定 / 核心代码构成 / 不出错纪律）](docs/CONFIG-SPEC.md)、
[价值口径汇总（漏斗 / 覆盖 / 回归 / 每缺陷调用成本）](docs/VALUE-REPORT.md)。
2026-11-11 起本周期怎么排、每天验什么见 [七日执行清单](docs/EXECUTION-2026-11-11-W1.md)，
过程与取舍见 [第二周期创作手记](docs/CREATION-NOTE-2026-11-11-cycle2.md)。

```powershell
npm run cli -- patrol --plan examples/patrol-self-test.json
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json
npm run cli -- docs-snapshot --project-id playraanger --project-root . --files docs/PROJECT-BOUNDARIES.md
npm run cli -- docs-history --project-id playraanger --project-root .
```

第一条是工具自身的显式巡检，需先运行开发服务；不是自动测试 Regex Realm。第二条逐对象判定「契约要求美术 / 实际接到什么」，不开浏览器、不调用模型。文档恢复用 `docs-restore-copy`，只导出新副本，不覆盖原项目。真实 VLM 已完成单次结构化截图审查；原生桌宠、真实模型增益与商业付费效果仍未验证。

一个可以运行的游戏测试工具原型：结构化状态与动作、可控回合游戏、探索、规则检查、缺陷包、独立回放和受限修复验证。

## 当前能力与真实边界

| 能力 | 当前状态 |
|---|---|
| 二维 Phaser 游戏与响应式工作台 | 已实现 |
| `observe()` / `act()`、快照、动作去重、逻辑步 | 已实现 |
| 宝箱重复发奖预置缺陷与正确构建对照 | 已实现，预置来源公开披露 |
| 规则探索基线、完整初始状态和动作序列 | 已实现；基线不是 AI |
| CLI 缺陷包、哈希、版本校验、独立回放 | 已实现 |
| SGLang / Chat Completions 风格模型适配器 | 已实现；真实 Ollama VLM 已完成单次截图审查，未取得生产游戏增益成绩 |
| L1 协议重试、L2 路径反馈、L3 独立新轮次 | 代码与测试替身已验证；真实模型增益尚未验证 |
| DOM 视觉几何检查与异常/正常夹具 | 已实现；不是 VLM |
| 受限修复配方、隔离文件、同路径回归 | 已实现；默认确定性配方，非任意 AI 代码修复 |
| 资产真值台账（C8）：图元代替美术、纹理 key 未注册/重复注册、资产缺失、未进构建包、哈希不符、清单差分 | 已实现并实测；phaser/pixi/dom/generic 四道，Unity `.meta`-GUID、Unreal Redirector/cook、Godot `.import`-`uid://` 未实现 |
| 精确指向接地 T1 名字 / T2 屏幕 / T3 引擎 | T1 按契约声明核实；T2/T3 无适配器，显式输出 `GROUNDING_UNAVAILABLE` 并停止，不从像素猜对象 |
| 视觉互证（X3）：视觉结论必须被工具级证据佐证才可立项，冲突两边并排 | 门已实现并对**真实 C8 台账**实测（注入 5 条假结论全部拦为 `UNVERIFIED`，1 条真结论 `FILED`，1 条与人声明的图元冲突判 `CONFLICT`）；**视觉半边未实测**——本机无 VLM，表里的视觉结论是注入的假结论，不是模型产出 |
| 债务棘轮：承认已知欠债，但只许账面变小 | 已实现对**真实台账**实测：3 条欠债全批 → 退出码 0；漏批 1 条 → 新增 1、退出码 1。不能批准「查不了」、不能预先批准、单条最长 365 天、契约一改旧批准全废；草稿文件会被拒 |
| 覆盖率账本（C9 前置）：人工范围定分母，空间 / 动作 / 交互对象三通道计数 | 已实现并对**真实轨迹**实测：21 条 / 84 步 → 3/59 格（5.1%）、2/6 动作、0 条走到出口；repro 缺状态字段时判 `unverified` 而非 0%，越界/走墙一律 `scope-mismatch` |
| 影响图 / TIA（C9 前置）：TS import 逆向闭包，运行期测试与类型检查分开 | 已实现并实测：65 模块 / 304 边 / 41 个测试文件；改协议 → 31/41（75.6%），改 `scene.ts` → 1/41 且资产契约必须重跑；非字面量动态导入一律 `UNRESOLVED` 并强制全量 |
| 静态看板账本 v2：运行身份（项目/构建/commit/规则版本/分母哈希）、`--project`/`--build` 三态过滤、缺陷链贯通、`--baseline` 六态比较 | 已实现并对**真实语料**实测（2026-11-11 02:1x 快照，420 个运行；同日 02:24 已漂到 424，语料随并发写入增长，**以当次账本为准**）：26 个构建分组、20 条缺陷链（已固化 1）、`--project grid-fixture` → 98 命中 + 32 排除 + 290 认不出 = 420、对上一轮账本比较 → 回归 0 / 无变化 5。`repair` 194 个（46%）认不出属于哪个项目（2026-11-11 快照）——落盘缺口 2026-11-12 已修：新 repair 产物携带源包 `build_info` 与 `reproId`，可归项目/构建/缺陷链（证据见 [配置规范](docs/CONFIG-SPEC.md) §8.1）；旧产物保持未知，不回写；页面像素级渲染仍未截图验证 |
| 审查台（`review`）：一条缺陷拆六关，每关两轴（主张成立吗 × 证据够不够）+ 证据格 + 反证 + 可复跑命令；回放对齐尺 / 越界尺 / 分母尺；离线签字回流 | 已实现并对**真实链**实测（2026-11-11T18:16Z 快照，collected 440 / 认不出 258）：六关 `pass/partial · pass/verified · pass/verified · unknown/unverified · unknown/unverified · pass/verified`，对齐尺 6 步 same；浏览器 file:// 像素级截图确认渲染；离线闭环（页面生成 JSON → 存盘 → `--record` 回流）与四条拒收路径实测；18 条测试 + `npm run check` 四步全 PASS。审查台自查出两个真实缺口：l6 `reset` 步无观测（部分验证，未修）、repair 产物缺 reproId 归不到链（不猜；2026-11-12 落盘已修，新产物可归链，旧产物保持未知） |
| 价值口径汇总（`value`）：缺陷漏斗 + 覆盖 + 回归拦截 + 每缺陷调用成本，只读拼账本 | 已实现并对**真实语料**实测（2026-11-12，465 个运行）：发现 29 → 重放一致 18 → 最小化 1 → 固化 1；case 29 / 确认 29 / 模型调用 0（全部 baseline 探索，真实模型未配置）；`--baseline` → 回归 0 / 无变化 1；29/29 成本样本 sha256 与盘上文件相符。金额永远未提供（无价格表不编单价）；退出码恒 0，是汇总不是门禁（见 [价值口径](docs/VALUE-REPORT.md)） |
| 本地任务控制台与会话 API | 已实现：启动/取消、逐步事件、L1/L2/L3 有界恢复、每轮独立证据包、报告与全轮下载；只支持明确注册的同契约夹具 |
| VLM 截图审查与最小改动建议 | 客户端/截图校验/HTTP/报告已实现；本机 Ollama `qwen2.5vl:7b` 单帧真实调用已成功，未证明生产游戏缺陷发现增益，不自动改源码 |
| 纯截屏视觉 Agent CLI | 已实现并在 Grid Lab 真实浏览器跑出 PASS / FAIL / INCONCLUSIVE 三组证据；使用校准规则规划，`modelCalls=0`，不读取 DOM、游戏 API、内存或结构化桥 |
| DGX Spark 单节点部署方案 | 已提供 SGLang / Ollama / PlayRanger 部署说明；真机性能、真实模型增益、调参、第二品类未验证 |

默认夹具 `duplicate-reward` 有意遗漏“已开启”检查。不要将它描述为在生产游戏里自然发现的缺陷。当前游戏没有随机源，包中写 `not_applicable` 和 `seed: null`，不虚构种子。

## 快速开始

需要 Node 24 或更高版本。当前验证版本：Node 24.22.1。依赖已在 `package-lock.json` 锁定。

```powershell
npm ci --ignore-scripts
npm run typecheck
npm test
npm run dev
```

开发地址默认为 `http://127.0.0.1:4317/`。若端口已占用，Vite 会报告实际端口。任务控制台在 `/console.html`；夹具工作台在 `/index.html`；纯视觉 Agent 证据在 `/visual-agent.html`。直接打开静态文件没有任务 API。

纯截屏 Agent 仅接受显式本地回环 URL，输出到新的 `runs/` 目录。下面命令使用已安装的 Edge；它不读取结构化游戏桥，也不在没有真实模型时伪造模型结果：

```powershell
npm run cli -- visual-agent --task "拿到钥匙并验证宝箱只发一次奖励" --target browser --url http://127.0.0.1:4317/ --fixture normal --browser-channel msedge --output runs/visual-agent-normal
```

退出码 `0=通过`、`1=画面断言失败`、`2=证据不足或受阻`、`3=停止/参数无效`。不同游戏必须重新校准视觉配置；当前 OCR 与场景识别只针对 1440×1050、DPR 1 的 Grid Lab。

构建后可以运行独立本地服务：

```powershell
npm run build
npm run control
```

独立服务默认 `http://127.0.0.1:4331/`，只绑定本机，不是公网 SaaS。文本模型和视觉模型均使用服务端环境变量；未配置时明确拒绝，不冒充 Mock AI。详见 [最新进度与验收](docs/PROGRESS-2026-11-16-agent.md)、[控制接口](docs/GAPS-AND-CONSOLE-2026-11-13.md) 和 [本轮创作手记](docs/CREATION-NOTE-2026-11-16-agent.md)。

工作台可选择构建、运行基线、单步、键鼠操作、固定动作复现、正常构建回归和导出。界面中的正常构建回归不是自动生成补丁；真正的受限补丁验证使用 CLI。

## CLI 闭环

在项目根目录运行：

```powershell
npm run cli -- doctor
npm run cli -- explore --provider baseline
```

第二条命令返回新的 `runs/case-...` 和 `runs/journal-...`。将实际 case 路径用于后续命令：

```powershell
npm run cli -- replay --case runs/case-<actual-id>
npm run cli -- repair --case runs/case-<actual-id>
npm run cli -- report --case runs/case-<actual-id>
```

尖括号是占位符，必须换成实际 ID。复现不调用模型；默认 repair 使用确定性可信配方，不是 AI 生成修复。

修复会生成一个新 `runs/repair-...` 目录，包括补丁、前后版本、相同验收脚本和结果。原文件不会被覆盖。验收把生成的奖励函数接入相同游戏动作处理器，重放原完整路径，并额外检查首次奖励、重复奖励和不同宝箱。通过后仍是 `PATCH_VALIDATED_PENDING_REVIEW`。

### 接真实模型

只在当前终端会话设置，不修改系统配置。以下不含密钥：

```powershell
$env:PLAYRANGER_MODEL_URL = 'http://127.0.0.1:8000/v1'
$env:PLAYRANGER_MODEL = '<actual-served-model-name>'
npm run cli -- doctor
npm run cli -- explore --provider model
```

模型名称必须与实际服务一致。需要凭据时自行通过 `PLAYRANGER_API_KEY` 环境变量注入，不要把值写入文件、提交或日志。

模型服务需支持 `response_format: json_schema`。模型响应仍有本地 Schema 和动作可用性校验；服务不支持时明确失败，不自动降级为基线或预录回答。模型错误不会把原始服务内容返回界面。

默认只允许 loopback 地址。远程模式需显式 `PLAYRANGER_ALLOW_REMOTE=1`，且使用 HTTPS；这会传输任务和可见状态，必须事先得到数据授权。DGX 在局域网不是自动等于已验证的本地部署；优先使用用户批准的安全端口转发。

```powershell
npm run cli -- campaign --provider model
npm run cli -- repair --provider model --case runs/case-<actual-id>
```

`campaign` 最多两轮，轮次分别保存，全部轮次共享总动作/调用/时间预算。L3 是把失败证据反馈给下一轮规划，不保证真实模型会因此变好。`repair --provider model` 仅让模型选择一个已允许的安全配方，不接受任意可执行源码，报告写明 `model-selected-recipe`。

## 测试与构建

```powershell
npm run build
npm test
```

端到端测试需要 Playwright 浏览器，首次安装可能需要数百 MB 下载：

```powershell
npx playwright install chromium
npm run test:e2e
```

Windows 已安装 Edge 时，可以使用独立无账号上下文：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL = 'msedge'
npm run test:e2e
```

测试会输出桌面和移动截图，并检查画布不是空白、没有页面横向溢出、方向键确实推进状态、原路径复现和未配置模型的失败状态。测试使用的 HTTP/策略替身不计为真实 AI 成果。

不要直接使用真实账号浏览器上下文。当前没有自动打开用户日常浏览器。

## SDK 最小接入

```typescript
const observation = window.playranger.observe();
const transition = window.playranger.act({
  command: "move_east",
  targetId: null,
  durationTicks: 1,
  actionId: "your-unique-action-id",
  expectedStateId: observation.stateId,
});
```

`checkpoint()` 和 `restore()` 属于调试/维护接口，不给规划模型使用。要适配其他游戏，应实现同样的状态、动作、快照、执行回执和随机源契约；两个函数不代表所有游戏两行接入。

语义接口测试覆盖规则；真实按键测试覆盖输入路径，不能混称。当前关卡地图完全可见，观察接口不提供缺陷 scenario、完整快照或源码。

## 缺陷包

```text
case-.../
  manifest.json
  initial_state.json
  rng.json
  actions.jsonl
  result.json
  report.md
```

Manifest 包含协议、规则版本、游戏代码哈希和必需文件哈希。读取时拒绝缺失索引、篡改、版本错误和越界路径。同构建检查状态与事件偏离；跨构建规则回归允许修复改变合法状态。哈希用于完整性，不能证明日志内容真实。

CLI explore 另存提交前动作 journal 与已提交 transition，便于识别中断时“已提交但未知结果”。浏览器导出是可查看 JSON，不冒充具有 Node 构建哈希的完整 CLI 包。Campaign 暂时只在轮次结束后持久化，不承诺进程崩溃恢复。

## 安全范围

- 本地开发服务仅绑定 loopback，API 检查 Host、Origin 和 JSON 请求体，不提供任意 URL、Shell 或文件读写工具。
- 规划输入只含可见状态；密钥仅服务端环境变量，不返回浏览器。
- 修复只接受固定配方和当前源码哈希，不接受源码字符串、任意路径或修改验收规则。
- 生成文件在新的隔离目录执行，子进程无模型密钥，有超时和输出长度限制。
- 隔离目录不是通用安全沙箱；当前没有执行任意模型生成代码的权限，也未宣称 Docker 沙箱验证完成。
- 复现、回归不重新规划；发现的产品违规不因恢复而变成 PASS。
- 不处理不可信外来游戏源码；所有本例代码和素材均为本项目自有样例。

## 项目结构

`apps/grid-game` 是游戏与工作台；`packages/protocol` 是协议；`packages/sdk-web` 是会话适配；`packages/runner` 是模型、探索、恢复、证据、回放、修复与报告；`tests` 是单测与浏览器测试。

`public/assets` 的机器人和宝箱为本项目原创 SVG 游戏素材；Lucide 图标、Phaser 等依赖保持各自许可证。模型权重不随仓库提供，使用时单独核验许可证。

后续优先事项：真实 DGX/SGLang 调用与延迟、VLM 证据、真实模型恢复效果、第二游戏接入、调参实验。截止前不能把这些未完成项写成成果。

## 2026-11-09：SGLang 对照与真实画面审查

新增命令与使用边界见 [SGLANG-AND-VISUAL.md](docs/SGLANG-AND-VISUAL.md)。

- `preflight` 核对健康、服务报告的模型列表、原生 model info 及结构化动作，不把兼容 API 或 loopback 地址当作 DGX 硬件证明。
- `evaluate-model` 预登记无恢复、L1、L1/L2、三层模式，保存所有启动记录、调用审计、独立轮次和复现结果；没有服务则只有 blocked 报告。
- `capture-visual` 对显式本机游戏地址采集实际 PNG 与哈希，不重新生成游戏场景。
- `visual-review` 使用单独的 VLM 配置读取截图和用户设计契约，输出中文场景、问题位置、原因假设、最小改动、范围、保留项和未知。
- `check-change` 拒绝未确认意图、超范围和已有正常检查退化；结果仍是待人工审阅，不提供真实项目写入工具。

Grid Lab 只是测试夹具，不是用户真实游戏的美术方案。本次未重做角色、地图、材质或把真实游戏替换为方块。尚未得到真实模型或 VLM 结果，不将新增接口写成已证实的 AI 效果。

## 2026-11-09 / 11-10：契约不变量与证据包 0.2

- **跨适配器不变量（11-09）**：`verifyTransition` 不再只查宝箱奖励。现在同时检查
  拒绝不改状态、`tick` 恰好 +1、金币不减少、`moved/blocked` 与位移一致、钥匙只能在钥匙位获得、
  通关需持钥匙且位于出口、交互后宝箱必须标记已开启。交互奖励规则仍是第一条断言。
- **证据包 0.2（11-10）**：case 目录新增 `build_info.json`（引擎/版本/平台/分辨率/输入/构建 hash），
  `manifest.json` 升为 0.2 并带 `createdAt`；`readArtifact` 同时接受 0.1 旧包。
- **`commit: null`**：表示当前工作树未纳入版本控制，用 `buildHash` 标识内容；不伪造 commit。
- 排期与每日验收：`docs/ROADMAP-2026-11-09-to-16.md`。
  第二游戏接入的阻碍与方案：`docs/AUDIT-2026-11-11-second-game.md`（未完成项保持未完成）。

### 规则接口与第二个实现（11-11）

- `apps/grid-game/src/game/rules.ts` 定义 `GameRules`；`rules-maze.ts` 是同规则集、不同地图的第二实现。
- 选择游戏：`npm run cli -- explore --provider baseline --game grid-maze`（默认 `grid-fixture`）。
  `doctor` 会列出已注册的 `games`，`build_info.json` 的 `gameId` 随所选游戏变化。
- 这只证明「第二个实现可运行」。**第二品类仍需状态契约泛化（C 方案）**，能力表里的「第二游戏：未完成」保持不变。

### 离线调参 harness（11-12）

- `npm run cli -- tune` 生成 `策略 × 恢复配置 × 场景` 的对照表（默认 32 行），写 `runs/tuning-<id>/matrix.json` 与 `report.md`；
  `--seed` 换种子、`--game` 换地图。
- 四个策略都是**合成策略**（`synthetic-*`，不是 AI）：基线 / 种子随机 / 稳定触发 L1 / 稳定触发 L2 后交回基线。
- 表只回答「恢复层级是否被触发、触发后是否仍完成探索」；不声称提升模型能力。

### 证据确定性（11-14）

- `npm run cli -- determinism`：同进程跑两次基线 episode，比较内容摘要与证据目录字节，并扫描四类泄漏
  （本机 root 路径 / Windows 盘符路径 / `Bearer <token>` / `api_key=`）；任一不满足退出码为 1。
- 报告改为四节：结论 / 证据 / 限制 / 未知（未验证）。文件名只用相对名，不写本机绝对路径。
- 承诺范围：同一构建、同一 Node 版本、同一策略。0.2 证据包带 `createdAt`，字节不同属预期。

### 第一版入口（11-15）

```powershell
npm run check                 # typecheck + 单测 + 构建
npm run demo                  # 探索 → 回放 → 报告 → 受限修复（约 2 秒）
npm run list                  # 最近 runs 摘要（--json 供机器读）
npm run cli -- --help         # 全部命令与退出码约定
```

实测指引见 [docs/TESTER-GUIDE.md](docs/TESTER-GUIDE.md)：5 条命令、期望值、反馈清单与「已知不做」。

## 2026-11-10：C8 资产真值 + X3 视觉互证

针对两条真实痛点：「生成的场景全变成方块，我不想要却不能指哪打哪」和「改了一个问题新问题又出现」。

- **C8 资产真值台账**（[docs/ASSET-TRUTH.md](docs/ASSET-TRUTH.md)）：由人写资产契约，工具逐对象判定「契约要求什么 / 实际接到什么」，
  定位到 `file:line` 与调用名。契约违反一律 FAIL 不降级为 WARN；查不了就是 UNVERIFIED（也置红）。
  契约声明是图元的地方判 PASS —— **工具不裁决美术风格**，不想做方块就不会被硬改成方块。
- **X3 视觉互证**（[docs/SGLANG-AND-VISUAL.md](docs/SGLANG-AND-VISUAL.md) §4.1）：VLM 的物体幻觉率量到 30–50%，
  所以一条视觉结论只有在工具级证据独立支持时才允许立项。三值：`FILED` / `UNVERIFIED` / `CONFLICT`；
  冲突时模型原话与工具事实**并排**留着，交人裁决。佐证只认显式 `objectId` 键匹配，不用 `bounds`（没有 T2 屏幕接地）。
- **债务棘轮**（[docs/ASSET-TRUTH.md](docs/ASSET-TRUTH.md) §6）：中期项目第一次跑出 FAIL 时只剩「关门」或「全修」两条路，
  棘轮给第三条——签字承认已知欠债，但账面只许变小。形态借了 Applitools 的「人审后批准」与 Roslyn/unity-meta-check 的抑制名单，
  但去掉了它们「永久有效、可覆盖一切」的口子：不能批准「查不了」，不能预先批准，单条最长 365 天，契约一改旧批准全废，
  草稿文件直接拒绝。**工具不给自己发批准。**
- 实测：C8 对自家 `apps/grid-game/src/scene.ts` 判出 3 起真实的「图元代替美术」；X3 用这份**真实台账**跑门，
  注入 5 条假视觉结论全部拦为 `UNVERIFIED`（判据要求 ≥5），1 条真结论 `FILED`，1 条与人声明的图元冲突判 `CONFLICT`。
  **视觉半边未实测**：本机没有可用 VLM，上述视觉结论是注入的假结论而非模型产出；获取 VLM 的方法见
  [docs/VLM-SERVICE-ACQUISITION.md](docs/VLM-SERVICE-ACQUISITION.md)。
  债务棘轮用同一份真实台账实测：3 条欠债全批 → 退出码 0；故意漏批 1 条 → `新增 1`、退出码 1。

## 2026-11-10：覆盖率账本 + 影响图 / TIA（C9 前置）

同一条痛点「改一个坏一个」的两半：先知道边界在哪，再知道哪里根本没走到。

- **覆盖率账本**（[docs/COVERAGE-AND-IMPACT.md](docs/COVERAGE-AND-IMPACT.md) §1）：分母必须由人写范围文件，
  轨迹只填分子；空间 / 动作 / 交互对象三通道分开算。没有轨迹时只报计数**不给百分比**，
  repro 轨迹缺状态字段判 `unverified` 而不是 0%，越界或走进声明不可达 → `scope-mismatch`。
- **影响图 / TIA**（同文档 §2）：TypeScript AST 静态扫 import，逆向闭包分「运行期测试」与「类型检查」两套；
  非字面量 `import()` / `require()` 一律 `UNRESOLVED` 并强制全量，不用猜。契约按自身 `sources` 判要不要重验。
- 实测：覆盖率 21 条真实轨迹 / 84 步 → 3/59 格（5.1%）、2/6 动作、**0 条走到出口**；
  影响图 65 模块 / 304 边 / 41 个测试文件，改协议核心选中 31/41（75.6%），改 `scene.ts` 只选 1/41 且资产契约必须重跑。
- 变异探针在真实源码上做 3 处改动，还原后 sha256 一致。第三处（网格东边界 `8 → 7`）第一轮**存活**——
  TIA 没漏选，但全量测试也没走到 `x = 8`；补上四边硬边界用例后重跑变为 `1 失败 / 漏选 0`。
  这正是覆盖率账本要抓的东西。

## 2026-11-10：静态看板（L0→L1→L2，反幻觉五条）

看板不是「一张好看的图」，而是把 `runs/` 变成一本每个数字都能点开核对的账本。

- **三层分工**（[docs/DASHBOARD.md](docs/DASHBOARD.md)）：L0 = `runs/<id>/` 产物只由执行器写；
  L1 = `ledger.json`（可复算、带 `ledger.sha256`）；L2 = 单文件 `index.html`，只渲染 L1，**视图层不产生新事实**。
- **五条反幻觉规则在数据层执行**：每个数字带 runId/字段/sha256；缺数据写「未提供」不写 0；
  同 label 样本 <2 标 `comparable=false` 且不画 SVG；聚合给公式与样本集；模型文字只作「模型观点，非证据」附注。
  证据 sidecar 哈希不符时，引用它的卡片直接降级为 `unknown`。
- 实测（2026-11-10 21:22 快照）：391 个 run → pass 72 / fail 85 / unknown 10 / info 224；覆盖率 5.1%（3/59）、
  资产真值 3 起契约违反 → 卡片 `blocked`；性能只有 1 个样本 → 页面只写「不构成趋势」；
  3 个带 sidecar 的文件校验全过，3 个没有 sidecar 的标「未校验」——不伪装成通过。

## 2026-11-11：看板账本 v2——运行身份、项目/构建过滤、基线比较

对着两个真实痛点做的：**「同一个缺陷改来改去、改好一个又冒出新问题」**，和**「一堆运行混在一起，看不出哪个项目哪个构建」**。

- **运行身份**（[packages/runner/src/identity.ts](packages/runner/src/identity.ts)）：只从已落盘产物读项目/构建/commit/规则版本/契约与范围哈希/`reproId`，
  读不到就是 `null`，**不拿目录名顶替**。字段清单来自对 420 个真实运行目录的普查，不是按 schema 想象。
- **过滤三态**：`--project` / `--build`（buildHash 或 commit 前缀）把运行分成 命中 / 明确排除 / **认不出身份**三类，
  三个数分别报，加起来等于扫描总数——认不出身份的运行既不悄悄算命中，也不悄悄算排除。
- **缺陷链**：同一个 `reproId` 贯通 录制 → 重放 → 最小化 → 固化，报「证据链走到哪一步」，**不报「缺陷修好了没」**。
- **基线比较**：`--baseline <上一轮 ledger.json|看板目录>` 只比同项目同检查面的最新判定，六种结论
  （回归 / 修复 / 无变化 / 有一侧没跑 / 判不出 / 不可比）。`repro-replay`、`repro-minimize`、`matrix` **不参与比较**——
  它们的 pass 是「复现成功」，反过来不代表修好了；规则版本或分母哈希变了直接判不可比，不许报修复。比出回归时退出码 1。
- 普查还查出两个**假身份**并修掉：`check/meta.json` 与 `freeze/manifest.json` 里的 `platform: win32-x64` 是宿主机而非被测构建
  （曾让 16 个运行聚成一个不存在的构建组）；`minimized.json` 的 `id` 是最小化产物的 id，不是源缺陷 id。
- 实测（2026-11-11 快照，420 个运行）：pass 72 / fail 99 / unknown 11 / info 238；26 个构建分组；20 条缺陷链（已固化 1）；
  认不出身份 249 个，其中 `repair` 194 个——**修复运行不记自己属于哪个项目，这是执行器的落盘缺口**，看板不替它编，已排进下一周期 P0-2。
  `--project grid-fixture` → 98 + 32 + 290 = 420；对上一轮账本比较 → 回归 0 / 无变化 5。
  `npm run check` 4/4 PASS；`tests/identity.test.ts` 19 个 + `tests/dashboard.test.ts` 33 个。

## 遇到问题先看这里（11-24）

- 排查手册：[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)（13 个真实症状：乱码、命名冲突、
  npm 权限、Playwright、模型、证据包、配置、端口、性能、清理）
- 示例库：[examples/README.md](examples/README.md)
- 文档与命令是否一致：`npm run docs:check`（加 `--exec` 会实跑 6 条只读命令）

## v0.1.0 一页说明（先看这个）

[`docs/V0.1-CAPABILITIES.md`](docs/V0.1-CAPABILITIES.md)：能干什么（10 条可实测能力 + 判据）、
不能干什么（6 条明确边界）、建议的 10 分钟实测路径、以及我最想知道的 5 条反馈。
发布冻结记录：[`docs/FREEZE-2026-11-26.md`](docs/FREEZE-2026-11-26.md)。

## Python 自动化试玩与测试 Agent（三合一，2026-12）

仓库同时保留独立的 Python 实现 `playranger/`，用于无 SDK 的自动化试玩与测试；A/B/C 三个方向共用
`GameSession / SessionAction / RuleGate` 契约（游戏规则 → 语义校验 → 角色约束）：

| 模式 | 能力 | demo_game 实测 |
|---|---|---|
| `--mode test` | 读状态 → 执行 → 断言 → 缺陷包（初始状态 / 种子 / 完整动作序列）→ 重放复现 | 4 步动作，HP 期望 100 实际 50，复现 3/3 |
| `--mode play` | 角色设定 + 记忆，被规则拒绝后重新决策 | 拦截 2 次 → 重决策 2 次 → 通关 |
| `--mode create` | 读工程 → 改码 → 真实校验 → 按失败反馈继续改 | 两条缺陷，1 轮补丁修复，复验通过 |

```bash
pip install -e .
playranger agent --mode test   --authorization-file examples/demo_game.auth.fixture.json
playranger agent --mode play   --policy rule --authorization-file examples/demo_game.auth.fixture.json
playranger agent --mode create --max-rounds 3 --authorization-file examples/demo_game.auth.fixture.json
```

证据快照：`docs/evidence/agent/`。边界：必须显式授权；`test` 为预写场景，不代表通用缺陷发现率；
Windows 原生会话已适配与单测，但未在真实端游窗口验证。
