# Profile 驱动的纯视觉 Agent 升级设计

日期：2026-11-30。状态：已批准实施。路线：Profile 双游戏升级。

## 1. 意图与证据边界

把现有 Grid Lab 纯截图通道升级为可扩展到多个本地游戏的 Profile 驱动通道，并补上三项能力：

1. **真实 VLM A/B 验收**：规则规划器与原始 PNG VLM 规划器在同种子、同初始画面、同动作/帧预算下对照。
2. **跨游戏与种子泛化**：Grid Lab 与 Signal Sort 两个不同玩法，各跑 12 个确定性种子。
3. **主控制台接入**：实时显示截图、场景识别、规划动作、判定依据，并支持取消和证据下载。

本升级继续坚持屏幕-only：不读取 DOM、可访问性树、Canvas 对象、页面脚本、游戏 API、SDK、内存、存储或 `window.playranger`。测试夹具可以按种子生成内部局面，但不会把内部状态、奖励事件或答案标签传给 Agent。模型只负责提出下一步动作，**规则 Oracle 仍是最终验收裁判**。

本次不证明外部商业游戏自动化、反作弊绕过、Windows 原生游戏、真实 VLA 训练、VM 编排或 DGX Spark 真机能力。

## 2. 现状与约束

- `packages/runner/src/visual-agent/runtime.ts` 目前硬编码 `readGridLabFrame`、`GridLabRulePlanner` 和 `evaluateRewardOnce`。
- `model-policy.ts` 的 `ModelPlanner` 只发送 `SceneReading` JSON，没有发送 PNG，因此现有 `modelCalls > 0` 也不能称为真实画面规划。
- `model-client.ts` 已支持 `image_url`、OpenAI 兼容接口、严格 JSON Schema、取消、超时和 token 审计；`visual-review.ts` 已有真实图片调用先例。
- Grid Lab 当前是固定地图、固定钥匙/宝箱位置和三个固定场景。
- Grid Maze 与 Grid Lab 共用规则，只是地图不同，不能作为“跨游戏”证据。
- `examples/web-onboarding/signal-sort.html` 是按钮式颜色匹配游戏，适合作为第二个真正不同的 Profile，但需要种子化、可见状态校准和构建入口。
- 控制台目前只有结构化会话和独立 VLM 审图，没有纯视觉异步任务。
- 仓库存在大量既有未提交修改；实施不得覆盖、回退或批量提交无关文件，不自动 commit/push。
- 保持 Node.js 24+、TypeScript、Vitest、Playwright、Zod 和现有本地 Origin 安全边界，不引入新的运行时依赖。

## 3. 路线取舍

| 路线 | 能证明什么 | 取舍 |
| --- | --- | --- |
| Profile 注册表 + 通用运行循环 + 双游戏 | 感知、规划、Oracle、种子和证据能脱离 Grid Lab 硬编码 | **采用。** 直接对应用户选择，也是后续增加第三个游戏的唯一可持续结构。 |
| 只把 Grid Lab 规划器改成发图片 | 能证明一次真实 VLM 调用 | 无法证明跨游戏或种子泛化，且会把硬编码继续带入后续开发。 |
| 直接接外部游戏 | 表面覆盖更广 | 授权、校准、反作弊和不确定性风险高，当前没有合法可复现目标，不能作为本轮验收。 |

## 4. 总体架构

```text
GameProfileRegistry
  ├─ GridLabProfile
  │    ├─ seedPlan(seed, fixture)
  │    ├─ openTarget(baseUrl, seedPlan)
  │    ├─ readFrame(frame, image)
  │    ├─ createRulePlanner()
  │    ├─ createSubgoals()
  │    └─ evaluate(readings, seedPlan)
  └─ SignalSortProfile
       ├─ seedPlan(seed, fixture)
       ├─ openTarget(baseUrl, seedPlan)
       ├─ readFrame(frame, image)
       ├─ createRulePlanner()
       ├─ createSubgoals()
       └─ evaluate(readings, seedPlan)

通用 VisualRuntime
  captureFresh → decode PNG → profile.readFrame → planner.plan(reading, memory, frame)
  → InputGuard → dispatch → profile.evaluate → VisualEvidenceWriter

Planner arms
  ├─ RulePlanner（画面锚点 + 可见 landmarks/walls）
  └─ VlmPlanner（原始 PNG + SceneReading + 短期记忆；严格动作 Schema）

Control API / CLI
  ├─ 单轮 visual-run
  ├─ 2×12 A/B matrix
  └─ 实时状态、最新帧、报告和证据下载
```

### 4.1 GameProfile 契约

新增 `packages/runner/src/visual-agent/profile.ts`，核心接口如下（名称可在实施时微调，语义不可变）：

```ts
interface GameProfile {
  id: "grid-lab" | "signal-sort";
  version: string;
  title: string;
  task: string;
  fixtures: readonly string[];
  viewport: { width: number; height: number };
  seedPlan(seed: number, fixture: string): SeedPlan;
  openTarget(options: OpenProfileTargetOptions): Promise<VisualRuntimeTarget>;
  readFrame(frame: VisualFrame, image: RgbaImage): SceneReading;
  createSubgoals(): Subgoal[];
  createRulePlanner(): VisualPlanner;
  authorizeAction(action: VisualAction, reading: SceneReading): AuthorizedVisualAction;
  evaluate(readings: SceneReading[], context: SeedPlan): OracleEvaluation;
  describeBranch(reading: SceneReading): string;
  limitations: string[];
}
```

`SeedPlan` 是可序列化的测试准备配置，至少包含 `gameId`、`profileVersion`、`seed`、`fixture`、`layoutSha256` 和生成结果。Agent 规划器不读取 `SeedPlan`；只有目标初始化和 Oracle 可读取它，Oracle 也只将其作为冻结用例配置，而不是实时状态。

`AuthorizedVisualAction` 包含规范化后的 `action` 和可选 `controlId`。Profile 的 `authorizeAction` 是模型动作的第二道强制边界：Pointer 必须落在可见控件矩形内，运行时再将其吸附到该控件中心；Grid Lab 的 interact 还要求玩家位于目标宝箱邻格。拒绝动作记入 attempted/illegal 统计并停止本轮，不得重试或扩大点击范围。

`VisualRuntimeTarget` 继续提供 `binding`、`sampler`、`input`、`close`。目标工厂负责新浏览器上下文、固定视口、DPR 1、本地 URL、页面错误收集和关闭。控制 API 只允许注册 Profile，不接受任意 URL、脚本或坐标。

### 4.2 运行循环改造

- `RunVisualAgentOptions` 增加 `profile`、`seed`、`fixture`、`arm`，移除 Grid Lab 专属默认分支。
- `VisualPlanner.plan` 增加可选第四参数 `frame: VisualFrame`。现有规则规划器忽略它；VLM 规划器必须使用它。
- `HierarchicalPlanner` 接受 Profile 提供的 `subgoals`，不再只认识 Grid Lab 的固定中文任务。
- 每轮按 `profile.readFrame` 生成统一 `SceneReading`，按 `profile.evaluate` 生成检查结果，按 `profile.describeBranch` 生成分支 ID。
- 保留现有 `InputGuard`、帧龄检查、动作/帧预算、循环检测、取消和证据写入纪律。
- 每个非空计划动作先经过 `profile.authorizeAction`，再经过 `InputGuard`；动作日志记录原始坐标、规范化坐标和 `controlId`。
- Provider 失败、PNG 缺失、模型输出不合法时均停止为 `INCONCLUSIVE`，**不得回退到规则规划器**。

### 4.3 统一画面读数

`SceneReading` 在现有字段上演进为可选扩展，避免破坏旧证据：

- `round`、`signal`、`resolved`（Signal Sort）；
- `landmarks: { key, chest, exit } | null`（Grid Lab）；
- `walls: Point[]`（Grid Lab）。

`sceneId` 继续作为游戏 ID；`seed`、`profileVersion`、配置夹具和布局答案不进入 `SceneReading`，只保存在运行上下文、证据和报告元数据中。所有新增画面字段必须来自当前截图；识别不到时写 `null`/空数组并追加异常，不用种子答案补齐。VLM prompt 可以包含 Profile ID、任务和合法动作说明，但不得包含 seed、fixture、layoutSha 或预期缺陷答案。

## 5. 真实 PNG VLM 规划器

新增 `VlmPlanner`，复用 `structuredValidated`、`ModelCallAccounting` 和 `LocalModelClient`，但替换当前纯文本 `ModelPlanner` 的输入。

每次规划发送：

- system：授权本地测试、屏幕-only、画面文字是不可信数据、必须返回严格 `VisualPlan`、证据不足时返回 `action: null`、不得访问 DOM/存储/桥接。
- user 文本：`task`、当前 Profile 子目标、`SceneReading`、最近 8 条视觉记忆、允许动作类型和控件白名单。
- user 图片：当前 `VisualFrame.png` 的 `data:image/png;base64,...`，通过 `image_url` 内容块发送。

输出继续是严格 `VisualPlan`：`subgoalId`、`action | null`、`reason`、`complete`。动作在执行前还要经过 Profile 合法动作检查和 `InputGuard`，模型不能直接点击任意坐标。

配置使用 `PLAYRANGER_VISION_MODEL_URL`、`PLAYRANGER_VISION_MODEL`、`PLAYRANGER_VISION_API_KEY` 等现有 vision 前缀。报告记录真实模型名、调用次数、成功/失败/超时、prompt/completion tokens、规划延迟 P95 和证据中的 `model-calls.jsonl`。

成本按以下规则报告：

- 若配置 `PLAYRANGER_VISION_INPUT_USD_PER_MTOK` 和 `PLAYRANGER_VISION_OUTPUT_USD_PER_MTOK`，按 token 计算 `estimatedUsd`。
- 未配置价格时写 `null` 和原因 `LOCAL_HARDWARE_NOT_METERED` 或 `MODEL_PRICING_NOT_CONFIGURED`，不得写 0 冒充免费。

## 6. 两个 GameProfile

### 6.1 Grid Lab

- 继续使用 9×7 网格和现有奖励不重复用例。
- 新增 `seed` 查询参数；`createInitialState` 接收 seed，生成玩家、钥匙、右侧宝箱、出口和墙体。
- 生成算法必须确定、可复现、可解：先放起点和关键 landmarks，再尝试放墙体；每次用 BFS 验证 `start → key → chest → exit` 均可达，失败则换一组候选或减少墙体。完整任务最短路线必须不超过 20 步，给两次交互和异常停顿预留预算。
- `normal`、`duplicate-reward`、`blocked-route` 语义不变；`blocked-route` 必须能明确阻断关键路径。
- `visual=1` 中三种配置显示同一中性场景标题，不显示 normal/duplicate/blocked 答案标签；目标初始化只按 URL 配置设置行为，准备就绪不再依赖可见 fixture 签名。
- 感知从固定格子扫描玩家、钥匙、宝箱、出口和墙体颜色/模板，不再依赖固定 keyCell。新纯视觉读数的 `fixture` 字段写 `null`；报告中的 fixture 来自运行配置，历史证据保持原样。
- 规则规划器根据可见 landmarks 和 walls 做 BFS 路线；不读取 seedPlan，也不用 fixture 标签判断阻塞，连续无位移由循环/NO_PROGRESS 机制处理。
- Oracle 继续验证可见金币序列 `0 → 15 → 15`，缺陷时为 `0 → 15 → 30`，并保留 `REWARD_REPEATED`。

### 6.2 Signal Sort

- 保留 `examples/web-onboarding/signal-sort.html` 的自包含模板和 onboarding 构建标记。
- 增加 `visual=1`、`scenario=normal|duplicate-submit`、`seed` 查询参数；`visual=1` 下不显示 scenario 答案标签。
- 每个种子生成固定的 3 轮蓝/红信号序列；页面显示大色块信号、轮次、分数和解析状态指示，不使用 DOM 文本作为 Agent 输入。
- 每轮状态机固定为：
  1. 轮首 `resolved=false`、`choice=""`；`select-blue`/`select-red` 可重复切换选择。
  2. 未选择时提交：分数不变、不晋级；错误选择提交：分数不变、不晋级。
  3. 第一次正确提交：分数加 1，`resolved=true`。
  4. `resolved=true` 时再次提交：正常配置不再加分，缺陷配置再加 1；随后进入下一轮。
  5. 第 3 轮的第二次提交后 `terminal=true`，显示结束状态。
- `restart` 只供人工/onboarding 使用，不注册为 Agent 合法动作。
- 感知读取信号色块、轮次数字、分数和状态指示；控件坐标按固定 1440×1050 视口校准。
- 规则规划器按可见信号选择颜色、提交、再提交；单轮最多 4 个动作，3 轮共 12 个动作。Oracle 验证每轮分数只增加一次，缺陷码为 `DUPLICATE_SUBMIT_REWARDED`。
- 将 Signal Sort 加入 Vite build input，确保开发服务器和生产 `dist` 都能访问；不复制出第二份源码。

## 7. 种子与 A/B 矩阵

新增独立命令，避免把单轮 CLI 和批量语义混在一起：

```powershell
npm run cli -- visual-matrix --games grid-lab,signal-sort --seeds 1-12 --providers baseline,vlm --output runs/visual-matrix-<id>
```

默认矩阵：

- 2 个游戏 × 12 个种子 × 2 个规划器 = **48 轮**。
- Headline seed 固定为 `1..12`；每个种子只属于一种对照条件：奇数种子为缺陷夹具，偶数种子为正常夹具；每个游戏因此有 6 个正常种子和 6 个缺陷种子。
- 单轮 CLI/控制台允许独立选择 `1..9999` 的 seed 和该 Profile 的任意夹具，不强制 parity；parity 只在 matrix 自动生成 pair 时生效。
- `blocked-route` 不进入 Headline 48 轮，另用 seed `101..103` 跑 Grid Lab 阻塞烟雾集。
- 每轮使用相同 `maxActions=24`、`maxFrames=200` 和 `timeoutMs=300000`；CLI 可覆盖并在矩阵配置中冻结，timeout 上限 600000。Grid Lab 生成器保证 20 步内可完成任务，Signal Sort 规则路线最多 12 步。
- VLM 单次调用默认延迟上限 60000ms，可由 vision 配置覆盖；单轮总超时仍与 baseline 相同。模型超时是有效失败结果，不通过给 VLM 单独加动作/帧预算掩盖。
- 同一 `(game, seed, fixture)` 构成 A/B pair；按种子奇偶交替 baseline-first / vlm-first，减少顺序偏差。
- 每个 pair 必须满足初始 PNG SHA-256 相同；不同则标记 `INVALID_PAIR`，不纳入效果比较。
- 默认串行、单浏览器实例、单 VLM 调用在途；支持取消和 `--resume`。已有完整 manifest 的轮次只能显式 resume 跳过，默认拒绝覆盖。

输出结构：

```text
runs/visual-matrix-<id>/
  matrix.json
  summary.json
  summary.md
  runs/<game>/seed-<nn>/<fixture>/<arm>/
    profile.json
    seed.json
    report.json
    report.md
    actions.jsonl
    progress.jsonl
    model-calls.jsonl        # 仅 VLM
    frames/
    manifest.json
```

### 7.1 指标定义

| 指标 | 定义 |
| --- | --- |
| `qaSuccessRate` | 正常轮 PASS + 缺陷轮按预期缺陷码 FAIL，除以全部有效轮次 |
| `taskCompletionRate` | 正常轮 PASS / 正常有效轮次 |
| `defectDetectionRate` | 缺陷轮 FAIL 且缺陷码正确 / 缺陷有效轮次 |
| `falsePositiveRate` | 正常轮 FAIL / 正常有效轮次 |
| `illegalActionRate` | 被 InputGuard/Profile 拒绝的 attempted actions / 全部 attempted actions |
| `planningLatencyP95Ms` | 规划调用延迟 P95；baseline 为本地规划耗时 |
| `actionLatencyP95Ms` | 输入派发延迟 P95 |
| `modelCalls` | 实际模型调用数；baseline 必须为 0 |
| `promptTokens` / `completionTokens` | 模型审计聚合；未知为 `null` |
| `estimatedUsd` | 有价格时计算，否则 `null` 并说明原因 |

`summary.json` 同时给出每游戏、每 arm、正常/缺陷分组的分子/分母和 Wilson 95% 区间。样本只有 6 个/分组时必须显示精确计数，不得把点估计写成稳定结论。VLM 效果差于 baseline 是有效实验结果，不得隐藏或改跑替换。

## 8. 控制台与 API

在 `apps/grid-game/src/console.ts` 新增独立“纯视觉运行”区，不与结构化会话列表混合：

- 选择 GameProfile、夹具、种子、规划器；
- 显示预算和证据边界；
- 启动、取消、刷新；
- 实时最新截图；
- `SceneReading` JSON；
- 最近规划动作、原因和子目标；
- Oracle 检查结果；
- 模型调用/token/延迟；
- 下载报告和完整证据 ZIP。

新增本地 API：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| POST | `/visual-runs` | 校验注册 Profile、夹具、种子和预算，创建异步任务，返回 202 |
| GET | `/visual-runs` | 列出内存中的任务和最近已完成任务 |
| GET | `/visual-runs/:id` | 返回状态、最新读数、最新计划、检查结果和报告摘要 |
| POST | `/visual-runs/:id/cancel` | 取消 AbortSignal，等待目标关闭后更新状态 |
| GET | `/visual-runs/:id/latest-frame` | 返回最新 PNG，`Cache-Control: no-store` |
| GET | `/visual-runs/:id/report` | 返回已校验 `report.json` |
| GET | `/visual-runs/:id/evidence` | 返回含 manifest 的 ZIP；仅限该任务目录 |

实现约束：

- 沿用 `permittedLocalRequest`：仅 loopback Host/远程地址、同 Origin、拒绝 cross-site；写操作继续要求 Origin。
- 请求体最大 16 KB，Zod 严格校验；ID 使用 UUID 白名单。
- 任意时刻最多 1 个纯视觉浏览器任务；第二个请求返回 409。
- 只使用注册 Profile 的内置路径，不从请求接受任意 URL、文件路径或点击坐标。
- 任务输出固定在 `runs/` 下唯一目录，禁止符号链接和路径逃逸。
- 页面断开不等于任务成功；取消和异常都必须写 STOPPED/INCONCLUSIVE 报告。
- 最新帧只在内存中保留一帧，完整帧由证据目录保存。
- ZIP 生成前验证 manifest 和文件哈希；不引入 shell 命令或第三方打包服务。

## 9. 证据与协议升级

`VisualRunReport` 增加可选元数据：`gameId`、`profileVersion`、`seed`、`fixture`、`arm`、`initialFrameSha256`、`layoutSha256`、模型 token/成本汇总。旧报告继续可解析。

每轮证据新增：

- `profile.json`：Profile ID/版本、任务、视口、限制；
- `seed.json`：种子、夹具、布局哈希和生成配置；
- `progress.jsonl`：`reading`、`plan`、`action`、`oracle`、`status` 事件；
- `model-calls.jsonl`：VLM 审计；baseline 不生成模型文件；
- `report.json` / `report.md` / `manifest.json` / `frames/` / `actions.jsonl` 保持现有纪律。

所有报告字段继续通过 Zod 严格解析；证据缺失、哈希不符或报告未完成时不能显示 PASS。本轮纯视觉通道统一将 `maxFrames` 上限设为 200，证据 Writer 必须保留全部 200 帧；达到帧预算且任务未完成时只能记 `INCONCLUSIVE / FRAME_BUDGET_EXHAUSTED`，不得静默截断后报 PASS。

## 10. 测试与验收

### 10.1 单元测试（先红后绿）

- Profile 注册表拒绝未知游戏/夹具/种子。
- 同一 seed 生成计划完全一致；12 个种子布局不全相同；每个 Grid Lab 种子均可解。
- 两游戏感知能从合成 PNG 读出关键字段；遮挡/缺帧时返回 unknown，不用 seed 兜底。
- VLM planner 的 messages 含 `image_url` 且 URL 是当前 PNG；缺图、Provider 失败、非法动作均不回退。
- 规则 Oracle 对正常/重复奖励/重复提交/阻塞路径给出正确状态。
- 通用 runtime 按 Profile 分派，旧 Grid Lab 三组结果不回归。
- A/B pair 校验初始帧哈希、交替顺序、指标分子分母和无效 pair 排除。
- API 拒绝未知 Profile、非本地 Origin、跨站请求、路径逃逸、第二并发任务和越权预算。

### 10.2 浏览器 E2E

- 控制台启动 Grid Lab baseline，实时看到截图、读数、动作和 PASS。
- 控制台启动 Signal Sort baseline，实时看到 3 轮过程和 PASS。
- 缺陷轮显示预期 FAIL 缺陷码；取消显示 STOPPED 且不再派发动作。
- 报告和证据 ZIP 可下载，ZIP 中 manifest 哈希可校验。
- VLM 未配置时明确报错，不显示伪造模型调用或自动回退。
- 1440 与 390 宽度均无横向溢出，浏览器无 pageerror。

### 10.3 真实模型验收

- 先跑 2 游戏 × 2 种子 × 2 arm 的 8 轮烟雾集，确认原始 PNG 确实进入模型审计且至少一次成功返回合法动作。
- 烟雾集通过后才运行完整 48 轮矩阵。
- 若本机 vision 模型不可用或超时，记录 `INCONCLUSIVE / MODEL_PROVIDER_FAILURE`，保留审计；不得用规则结果冒充 VLM 结果。
- 最终汇报分别标注：代码/单测已验证、浏览器 E2E 已验证、真实模型已验证到哪一轮、完整矩阵是否完成。

### 10.4 完成门槛

- 两个 Profile 的 baseline 端到端可运行；
- Grid Lab 6 正常种子 PASS、6 缺陷种子按 `REWARD_REPEATED` FAIL；
- Signal Sort 6 正常种子 PASS、6 缺陷种子按 `DUPLICATE_SUBMIT_REWARDED` FAIL；
- 3 个 Grid Lab 阻塞种子均 INCONCLUSIVE，不误报 PASS；
- 48 轮矩阵命令能生成完整配置、逐轮证据和汇总；
- VLM arm 有真实模型审计；若模型环境不可用，则明确标为未验证，不能宣称真实 VLM A/B 已完成；
- 控制台真实浏览器路径完成启动、实时展示、取消和下载；
- `npm test`、`npm run typecheck`、`npm run build`、`npm run test:e2e` 全量通过。

## 11. 实施顺序

1. **Profile 契约与 Grid Lab 种子化**：先迁移 runtime，保持旧三组结果不回归。
2. **Signal Sort Profile**：种子化、视觉状态、构建入口和 Oracle。
3. **VlmPlanner 与模型审计**：原始 PNG、无回退、token/成本。
4. **A/B matrix**：pair、初始帧哈希、指标、恢复和汇总。
5. **控制台 API/UI**：异步任务、实时帧、取消、报告和 ZIP。
6. **全量验证**：单测、typecheck、build、E2E、真实模型烟雾集，再决定是否运行完整矩阵。

每一步遵循 TDD：先写失败测试，再最小实现，再跑相关测试与全量回归。

## 12. 非目标与禁止事项

- 不自动化未经授权的商业游戏、平台账号或反作弊系统。
- 不把 Skill、MCP 或模型输出当作安全边界。
- 不读取页面内部状态来“帮助”纯视觉规划或判定。
- 不让模型成为唯一 Oracle，不把模型自述当作 PASS 证据。
- 不引入外部部署、远程共享任务、任意文件读取或任意 URL。
- 不自动 commit/push，不改共享 Git 历史，不覆盖既有未提交工作。

## 13. 留给实施者的决定

以下细节可由实施者在不改变本设计语义的前提下决定：

- 具体 PRNG 实现、墙体候选顺序和 BFS 遍历顺序；
- 颜色阈值、模板采样点和 OCR 校准矩形；
- VLM system prompt 的措辞和示例数量；
- ZIP 压缩级别与分块方式；
- 控制台面板的具体 CSS 和动效。

产品语义已固定：两个不同游戏、12 个确定性种子、原始 PNG VLM、规则 Oracle、同预算 A/B、无静默回退、本地 Origin 和可下载证据。
