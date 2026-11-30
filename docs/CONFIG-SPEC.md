# 配置规范：三类设定、核心代码构成与不出错纪律

2026-11-12。回答三个问题：**功能强大的 Agent 需要哪些组成部分；核心部分怎么设定才能保证真实做事时不出错；解决关键痛点的能力对应怎么加。**
本文是设定层面的规范，不是功能清单；功能现状以 README 能力表与各垂直线文档为准。

总纲一句话：**这个 Agent 的力量来自显式契约，不是来自调参。**
「不出错」不承诺零错误——承诺的是：**出错时具名、有界、可追、不静默装绿。**

---

## 1. 设定分三类，各有不同的家

混在一起就是灾难：把判据做成参数，模型就能「调」掉验收；把密钥写进配置文件，就会随仓库外泄；把契约写死在代码里，换一个游戏就要改源码。

| 类别 | 是什么 | 载体 | 谁写 | 变更纪律 |
|---|---|---|---|---|
| **A 契约类** | 「游戏应该是什么样」的声明 | 版本库里的 JSON 数据文件 | 人写，工具只执行 | schema 严格校验 + 哈希绑定 + 契约一变旧批准全废 |
| **B 能力类** | 「这次怎么跑」的旋钮 | `.playrangerrc.json` + 环境变量 | 人写 | CLI > 文件 > 默认；非法具名报错，不静默回退 |
| **C 人的主权** | 工具永远不能替人做的决定 | **不做成设定** | 只有人 | 没有任何配置项、环境变量或模型输出能绕过 |

### 1.1 A 契约类：每加一条契约，Agent 就多一个能判定的面

| 契约 | 示例文件 | CLI 入口 | 身份锚 | 违反时 |
|---|---|---|---|---|
| 设计契约 | `examples/design-contract.json` | `visual-review` / `check-change` | 提案哈希 | 建议超范围 → `VISUAL_RECOMMENDATION_OUT_OF_SCOPE` |
| 资产契约 | `examples/asset-contract-grid-game.json` | `asset-truth` | `contractSha256` | 缺契约 → `ASSET_CONTRACT_REQUIRED`；基线契约不同 → `ASSET_BASELINE_INCOMPATIBLE` |
| 覆盖范围（分母） | `examples/coverage-scope-grid.json` | `coverage` | `scopeSha256` | 缺范围 → `COVERAGE_SCOPE_REQUIRED`；重复/越界格 → `COVERAGE_SCOPE_INVALID` |
| 影响图边界 | `examples/impact-scope-playranger.json` | `impact` | sources/tests 清单 | 缺边界 → `IMPACT_SCOPE_REQUIRED`；动态导入不可解析 → `UNRESOLVED` 强制全量 |
| 巡检计划 | `examples/patrol-self-test.json` | `patrol` | 计划哈希 | 缺计划 → `PATROL_PLAN_REQUIRED`；基线不可比 → `PATROL_BASELINE_INCOMPATIBLE` |
| 结构断言规则 | `examples/structure-rules-l6.json` | `structure` | 规则文件 | 缺规则 → `STRUCTURE_RULES_REQUIRED`（查哪些字段由人写，工具不猜） |
| 性能输入 | `examples/perf-input-l6.json` | `perf-gate` | 输入文件 | 无帧数据 → `PERF_INPUT_EMPTY`，不下性能结论 |
| 包体预算清单 | `examples/budget-plan-regexrealm.json` | `preflight-budget` | 清单文件 | 空清单 → `BUDGET_PLAN_EMPTY`，不当作通过 |
| 配置不变量规则包 | `packages/runner/preflight-rules/` | `preflight-rules` | `packId`（进身份层 `ruleVersion`） | 结构非法 → `PREFLIGHT_RULES_PACK_INVALID` |

共同纪律（全部已有执行点，不是口号）：

1. **分母由人写。** 地图多大、动作几种、哪些对象要美术——工具不推断，缺了就报具名错误停下。
2. **Zod `.strict()`。** 未知字段、越界值一律拒绝，不悄悄忽略。
3. **哈希绑定。** 契约哈希进运行身份（`identity.ts` 的 `contractSha256` / `scopeSha256`）；分母变了，两次运行不是同一个验收，不能硬比。
4. **债务棘轮。** 承认欠债可以，只许账面变小；批准必须由人补 `reason / owner / expiresOn`（工具只出草稿，`APPROVALS_DRAFT_NOT_ACCEPTED`）；单条最长 365 天；不能批准「查不了」（`APPROVAL_CANNOT_COVER_UNVERIFIED`）；契约一改旧批准全废（`APPROVALS_CONTRACT_MISMATCH`）。

### 1.2 B 能力类：保持小而严格

配置文件 `.playrangerrc.json`（可用 `PLAYRANGER_CONFIG` 环境变量改指别处），schema 在 `packages/runner/src/config.ts`，示例 `examples/playrangerrc.example.json`：

| 字段 | 取值 | 说明 |
|---|---|---|
| `game` | 1–40 字符 | 已注册游戏 id（`doctor` 可查） |
| `scenario` | `normal` / `duplicate-reward` / `blocked-route` | 场景 |
| `provider` | `baseline` / `model` | 决策来源；model 需另配环境变量 |
| `runsDir` | 仓库内相对目录 | 绝对路径与 `..` 拒绝（`RUNS_DIR_MUST_STAY_INSIDE_ROOT`） |
| `budgets.maxActions` | 1–1000 | 单轮动作上限 |
| `budgets.maxModelCalls` | 0–1000 | 模型调用上限 |
| `budgets.maxMs` | 1000–3600000 | 单轮墙钟上限 |

优先级：**CLI 参数 > 配置文件 > 内置默认**。非法 JSON → `INVALID_CONFIG_JSON`；非法字段 → `INVALID_CONFIG`。**不静默回退**——悄悄用默认值会让「我明明配了」变成排查黑洞。

模型端点走环境变量（`packages/runner/src/model-client.ts`），**不进配置文件**：

| 环境变量 | 作用 |
|---|---|
| `PLAYRANGER_MODEL_URL` / `PLAYRANGER_MODEL` | 文本模型端点与模型 id（缺 → `MODEL_NOT_CONFIGURED`） |
| `PLAYRANGER_API_KEY` | 可选鉴权 |
| `PLAYRANGER_VISION_MODEL_URL` / `PLAYRANGER_VISION_MODEL` / `PLAYRANGER_VISION_API_KEY` | 视觉模型同构 |
| `PLAYRANGER_ALLOW_REMOTE=1` | 远程模型显式同意；默认只认本地，远程必须 https（`REMOTE_MODEL_REQUIRES_TLS`） |
| `PLAYRANGER_DISABLE_THINKING=1` | 关闭思考段（按服务兼容性） |

URL 纪律：不带账号密码/query/hash（`INVALID_MODEL_URL`），必须以 `/v1` 结尾（`MODEL_BASE_MUST_END_WITH_V1`）。

**克制原则：**
- 密钥不进 rc 文件——rc 会随仓库走，环境变量不会。（本项目正为 npm 明文头疼，这是同一类坑。）
- 预算是唯一该常调的旋钮——它是**安全阀**不是性能阀：调大预算不会让结论更真，只会让错误更贵。
- 新增 B 类字段必须先有真实使用场景，且同步改 schema + 示例 + 错误码 + 测试（见 §6）。

### 1.3 C 人的主权：永远不做成设定

| 决定 | 执行点 | 工具能做的 |
|---|---|---|
| 验收判据 | oracle 规则冻结；repair 验收脚本冻结原路径规则 | 执行判据，不能改判据 |
| 美术方向 | `asset-truth` 只判定不生成；参考图需批准（`VISUAL_REFERENCE_NOT_APPROVED`）；修复 `artOrMapChanged=false` | 报告「契约要美术 / 实际接到什么」，不决定风格 |
| 合并批准 | 修复终态永远是 `PATCH_VALIDATED_PENDING_REVIEW` | 出隔离补丁 + 验证证据，不自动合并 |
| 债务批准 | 棘轮批准文件由人补全 | 只出草稿 |
| 审查签字 | `review --record` 离线记录；一关一票；指认必须命中真实证据格（`REVIEW_BASIS_UNKNOWN`）；驳回必须写理由 | 摆证据，不替人裁决 |
| 固化决定 | `repro promote` 是显式命令 | 不自动固化 |
| 远程数据授权 | `PLAYRANGER_ALLOW_REMOTE` 显式开关 | 默认不出本机 |

这一类直接回答「我不想做就不要硬改硬加」：**Agent 没有任何配置项能绕过人的「不要」。** 模型输出、配置文件、命令行参数在这七道闸前一律平等——都过不去。

---

## 2. 核心代码构成：九类，各管一段

模块清单来自 `packages/runner/src/` 真实文件（2026-11-12 核对），不是设想。

| # | 类别 | 模块 | 职责边界 | 读哪类设定 |
|---|---|---|---|---|
| 1 | 协议与感知 | `packages/protocol`、`packages/sdk-web`、`webgl-adapter`、`games`、`platforms` | observe/act 契约、快照、状态哈希；只描述事实不下结论 | 协议版本（写死，升版本即断代） |
| 2 | 执行与调度 | `episode`、`sequence-run`、`l6`、`matrix`、`tuning`、`watch`、`patrol`、`replay`、`determinism` | 跑回合、录证据、预算截断；不判定对错 | B（预算/场景）+ A（巡检计划） |
| 3 | 判定与证据 | `oracle`、`policy`/`policies`、`evaluation`、`cross-check`、`contrast`、`vision`、`visual-evidence`、`visual-review`、`review` | 规则判定、两轴结论、反证、视觉互证、审查台 | A（设计契约）+ C（签字） |
| 4 | 身份与账本 | `identity`、`runs-index`、`dashboard`、`build-info`、`artifact`、`derive`、`report`、`dossier` | 从产物读身份（不猜/不混/可追）；L0→L1→L2 账本，视图不产新事实 | 只读产物，不吃配置 |
| 5 | 资产与真值 | `asset-truth`、`asset-contract`、`asset-closure`、`asset-ratchet`、`asset-report`、`glyph-audit` | 逐对象判定契约 vs 实际；债务棘轮 | A（资产契约）+ C（批准） |
| 6 | 覆盖与影响 | `coverage`、`impact`、`import-probe`、`structure` | 分母账本、改动爆炸半径、结构断言 | A（范围/边界/规则） |
| 7 | 修复与边界 | `repair`、`change-guard`、`recovery`、`minimize`、`repro`、`repro-replay`、`promote`、`memory-undo` | 隔离修复、最小化、重放、固化；只执行可信配方 | B（预算）+ C（合并/固化） |
| 8 | 配置与安全 | `config`、`paths`、`root`、`errors`、`model-client`、`console`、`preflight-*`、`document-vault`、`vault-gc`、`docs-check`、`ingest`、`freeze` | 输入校验、路径越界防护、具名错误、模型边界、文档保护 | B 的全部 + 校验 A |
| 9 | CLI 与人机界面 | `cli`、`usage`、`explain` + review/dashboard 内嵌页 | 命令解析、用法、离线审查页（CSP `default-src 'none'`，无网络） | 汇聚三类，不新增事实 |

**「真实做事不出错」的核心设定，就落在第 3、4、8 类上**：判定层保证结论有两轴和反证，身份层保证每个数字点得回原始产物，安全层保证非法输入在门口就被具名拒绝。其余各类的「不出错」靠的是不越权——执行层不判定，视图层不产事实，修复层不合并。

---

## 3. 痛点 → 能力 → 设定：关键解决问题的能力怎么加

### 痛点一：「全是方块，指哪打哪做不到，我不想做就不要硬改硬加」

| 已有能力 | 怎么起作用 | 对应设定 |
|---|---|---|
| 资产真值（C8） | 逐对象判定「契约要求美术 / 实际接到什么」：图元代替美术、纹理未注册、资产缺失、哈希不符都入账 | A：资产契约由你写——**你说哪个对象要真美术，工具才查哪个** |
| 精确指向接地 | T1 按契约声明核实名字；T2/T3 无适配器时显式 `GROUNDING_UNAVAILABLE` 并停止，**不从像素猜对象** | A：契约声明；C：不猜是纪律不是参数 |
| 修复越界尺 | `artOrMapChanged=false`、保护清单哈希前后一致 | C：美术与地图永远不被工具触碰 |

**要加的能力：引擎接入包（T2/T3 适配器，Unity/Unreal/Godot）。** 这是「测你的真游戏而不是方块夹具」的正面。加法纪律：每个引擎适配器必须自带该引擎的真值口径（Unity `.meta`-GUID、Unreal Redirector/cook、Godot `.import`-`uid://`），没有真值口径的适配器不准进——否则只是把「猜」从像素层搬到引擎层。**排序在真实模型实测之后**（见 §7）。

### 痛点二：「改了一个问题新问题又出现，把原来没问题的改错了，一改全是新问题」

| 已有能力 | 怎么起作用 | 对应设定 |
|---|---|---|
| 影响图 / TIA | 改动前报「这一改会炸多大」：逆向 import 闭包圈出必跑测试；动态导入不可解析 → 强制全量 | A：影响图边界 |
| 覆盖率账本 | 人工分母 + 三通道计数，「测过多少」有数；缺状态字段判 `unverified` 不是 0% | A：覆盖范围 |
| 基线比较 | 同项目同检查面 pass→fail 才算回归；分母/契约变了判不可比 | 身份锚自动生效 |
| 隔离修复 + 同路径回归 | 补丁只在隔离目录；验收冻结原路径规则 + 移动/碰撞/快照/出口 preservation | C：不自动合并 |
| **修复身份贯通（本次落地）** | repair 产物携带源包 `reproId` 与 `build_info`，修复运行归到缺陷链——「哪次修复对应哪条缺陷、修后重放结果如何」一条链看全 | 落盘纪律：只携带源包真实存在的 id，读不到写 null，不猜不回写 |

修复身份缺口是这条链的最后一环：此前 203 个 repair 运行因产物没写 `reproId` 归不到任何链（审查台只能如实报「归不到，不猜」）。本次改动后**新产物**可归链；**旧产物保持未知**，不推断也不回写——历史账不涂改。

---

## 4. 真实做事不出错：七道纪律（全部有执行点）

先说诚实话：**没有任何设定能保证零错误。** 能保证的是错误发生时的四个性质：具名（知道错在哪）、有界（不会扩散）、可追（点得回证据）、不装绿（不会悄悄判通过）。

| # | 纪律 | 执行点 | 违反时 |
|---|---|---|---|
| 1 | 输入严格校验，不静默回退 | 所有 schema `.strict()`；`config.ts` 具名错误 | `INVALID_CONFIG` 等，门口拒绝 |
| 2 | 执行有界 | budgets 三重上限 + 动作去重 + 逻辑步 + 墙钟 | `WALL_CLOCK_LIMIT` / `BUDGET_TRUNCATED`，截断如实记录 |
| 3 | 结论两轴 + 反证 | verdict(pass/fail/unknown) × confidence(verified/partial/unverified)；每条主张带「什么会推翻它」 | 反证 triggered → 退出码 1；unchecked ≠ 已排除 |
| 4 | 证据哈希 + 身份白名单 | 每个证据格带 sha256；`identity.ts` 只读真实会写的文件 | 哈希不符拒绝当基线；认不出身份写 null 不猜 |
| 5 | 边界隔离 | 修复只在隔离目录；保护清单前后哈希；越界尺 | `originalProjectWritten=true` 即越界触发 |
| 6 | 人闸 | 离线签字、一关一票、证据变旧裁决失效、不自动合并 | `REVIEW_RECORD_STALE` / `REVIEW_BASIS_UNKNOWN` |
| 7 | 错误具名且不外泄 | `errors.ts` 每码配「下一步」；`formatError` 非安全消息统一 `COMMAND_FAILED` | 服务返回的敏感内容不进终端；`tests/errors.test.ts` 防表与代码漂移 |

给模型的「人设」同样走契约而不是性格描述：`docs/PROMPT-CHAIN.md` 的 L0–L5 提示词链，每层带「不许做」清单、证据字段义务、schema 校验、反证与两轴、人工签字——**每层都有违反就变红的执行点**。人设会漂移，契约不会。

---

## 5. 三类设定的判定口诀

拿到一个新设定需求，先问三个问题：

1. **它描述「游戏应该是什么样」吗？** → A 类：写成 JSON 契约，进版本库，配哈希锚与具名错误。
2. **它描述「这次怎么跑」吗？** → B 类：进 rc schema 或环境变量，配示例与测试；密钥永远走环境变量。
3. **它是一个「决定」吗（验收/美术/合并/批准/签字/固化/数据授权）？** → C 类：**不做成设定**。做成设定就等于允许别人（或模型）替你做决定。

---

## 6. 新增设定的流程（A/B 通用）

1. 定类（§5）；C 类直接拒绝，改为加一道人闸。
2. schema：Zod `.strict()`，字段给取值范围；A 类同时声明身份锚（哪个哈希进 `identity.ts`）。
3. 错误码：每个拒绝路径一个具名码，进 `errors.ts` 并配「下一步」；`tests/errors.test.ts` 会反向校验漂移。
4. 示例：`examples/` 加一份可跑的最小示例。
5. 测试：合法路径 + 每个拒绝路径各一条；涉及身份的补 `readIdentity` 断言。
6. 文档：CLI 用法进 `usage.ts`（`tests/docs.test.ts` 强制每个命令有用法）；本规范对应表补一行。
7. 门禁：`npm run check`（typecheck→test→build→promoted）+ `npm run docs:check -- --exec` 全绿才算落地。

---

## 7. 排序与边界（2026-11-12 决定）

**顺序：补 repair 身份缺口（本次，纯落盘）→ 真实模型实测（把模型规划/VLM/L1-L3 增益的「未验证」变成数字）→ 引擎接入包 → 恶意观测注入红队夹具（远期，2026-11-12 记入）。**
取舍：先铺引擎适配能更快接触真实用户游戏，但模型增益没实测之前铺得越宽，未验证的主张越多——本项目的卖点是「每条主张都有证据」，社区版提交在即，不先稀释它。

**远期一笔：恶意观测注入红队夹具。** 排在引擎接入包之后，因为它和 T2/T3 适配器共用「真实页面」攻击面：适配器一旦开始读真实游戏页面，观测内容就成了注入向量——恶意页面可以伪造观测、在状态字段里夹带指令，试图把 Agent 的判定带偏。夹具要验证的是既有纪律在对抗输入下仍然成立：观测只过 Zod `.strict()` 当数据、不当指令；模型文字只作附注不进判定路径；越界尺与保护清单不因观测内容而松动。现状：这些纪律已实现并对正常/故障夹具实测，但**对抗性观测注入未测**——不声称「防注入」，只声称「注入面尚未被红队验证」。没有引擎适配器之前，这个攻击面在本工具里基本不存在（夹具页面是自己写的），所以不提前做。

边界（与 README 一致）：
- 真实模型 / VLM / 原生桌宠 / 商业付费效果：**未验证**。
- T2/T3 引擎接地适配器：**未实现**，显式 `GROUNDING_UNAVAILABLE`。
- 旧 repair 产物身份：**保持未知**，不推断不回写。
- 模型端点未配置时一切模型相关命令报 `MODEL_NOT_CONFIGURED`，不伪造结果。

## 8. 验证记录

- 本规范引用的 schema / 错误码 / 模块清单：2026-11-12 逐一对照源码核对（`config.ts`、`model-client.ts`、`errors.ts`、`identity.ts`、`repair.ts`、`examples/`）。
- repair 身份缺口修复（`reproId` 落盘）：实施与门禁证据见下方回填。

### 8.1 repair 身份修复证据（2026-11-12 回填）

**改动**（纯落盘 + 读取，不改判定、不改验收）：
- `packages/runner/src/repair.ts`：`RepairResult` 增 `reproId: string | null`；`validateRepair` 增第 7 参 `sourceReproId`（非法 → `INVALID_REPRO_ID`）；新增 `readSourceReproId(dir)`——只认源包 `repro.json` 里合法 id，缺失/损坏/非法一律 null。
- `packages/runner/src/cli.ts`：`repair --case` 分支从源目录读 `readSourceReproId` 并传入。
- `packages/runner/src/errors.ts`：注册 `INVALID_REPRO_ID`（配「下一步」，漂移守卫覆盖）。
- `tests/repair.test.ts`：+7 条（落盘归链 / null 不猜 / 非法具名拒绝 / readSourceReproId 四态）；新测试用仓库内临时 runsDir 并测后清理，不污染真实语料。
- `tests/dashboard.test.ts`：缺陷链时序夹具用 `utimes` 钉死目录 mtime（修复既有毫秒级平局抖动，与本次功能无关）。

**已验证**（附命令与关键输出）：
- `npm run check` → `1/4 PASS typecheck 6.9s · 2/4 PASS test 36.5s · 3/4 PASS build 8.8s · 4/4 PASS promoted 2.1s · DONE PASS`（最终代码）。
- `npx vitest run` → `Test Files 61 passed (61) / Tests 605 passed (605)`（较上次 598 +7）。
- `npm run docs:check -- --exec` → 57 份文档 PASS + 6 条只读命令实跑 PASS。
- 真实 CLI 负路径：`explore --scenario duplicate-reward` → `DEFECT_CONFIRMED`（4 动作）；`repair --case runs/case-a8dadbd8-…` → `acceptancePassed=true`、`buildInfo.gameId=grid-fixture`、`reproId=null`（源包无 repro.json，如实写 null）。产物：`runs/repair-5e51b083-85d6-4e6a-bbaf-49dad0ba65f1`。
- 真实账本：`dashboard --json` 中该 repair 运行归入 `grid-fixture / build f1322382… / webgl / chest-v1` 构建组（修复前 repair 全部落在「认不出」组）。

**部分验证**：正路径（源包带 repro.json → 修复归链）由单测覆盖「落盘 → `readIdentity("repair")` 读出 → sources 含 `verification.json:reproId`」全链；浏览器 l6 录制 → repair 的端到端未跑（需开发服务 + 浏览器，不擅自起服务）。

**未验证 / 不做**：旧 repair 产物保持未知，不推断不回写；campaign 内存修复无源目录，reproId 恒 null（如实）。