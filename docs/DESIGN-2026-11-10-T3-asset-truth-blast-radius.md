# PlayRanger T3 垂直深化：资产真值 与 回归爆破半径（2026-11-10）

> 接 T2（`DESIGN-2026-11-10-vertical-deepening.md`）。T2 定义了 C1–C7 与 11 个工位、反幻觉协议、Archivist、Buddy、定价与 90 天顺序。
> 本文**不重复 T2**，只补三样东西：
> ① 用户最痛、但 T2 没有对应垂直线的两条线（C8 资产真值 / C9 回归爆破半径）；
> ② 跨线组合层（组合之后才出现的新能力）；
> ③ 三个必须先修的代码级阻塞（不修，C8/C9 只能跑在玩具夹具上）。
>
> 本文只做判断与规格，不含实现代码。所有外部数字均标来源与口径等级（L0–L5，沿用 T2 §6.1）。
> 本轮**未运行模型、未跑 VLM、未接入真实引擎**；凡未实测处一律标注。

---

## 0. 结论先行

1. **T2 的 P0–P8 排序是对的，但用户最痛的两条没有对应的垂直线。**
   - 「接入真实游戏全变方块」= `RESEARCH-2026-11-10.md` §4 排序**第 5**，散落在 C2 Preflight（资产引用）与 C5 Eyes（缺字），**没有一条线负责「美术到底有没有接上」**。
   - 「一改全是新问题」= 同表排序**第 1**，但 T2 只给了一个 Guard 门（回归门 + flaky 隔离），**没有「改动进来先算炸多大」**。
   这两条补成 **C8 / C9**，是本轮主交付。

2. **C8 命中一个真实的市场空白。** 现有工具（Unity Project Auditor、Odin Validator、UE Data Validation、Missing References Finder）查的是「**引用断了**」；
   **没有工具查「代码本来就没打算用美术，直接生成了图元」**。前者是 bug，后者是**意图缺失**。
   用户的痛点正是后者。所以 C8 的核心不是又一个扫描器，而是**资产契约（Asset Contract）**：对象 X 必须渲染资产 Y，否则 **FAIL 而不是 WARN**。
   Unity 官方自己发表过《The placeholder asset problem》，承认占位资产会扭曲试玩判断——但没有给出「契约化」的解法。[L2]

3. **C9 也命中一个真实空白。** 测试影响分析（TIA）在通用软件已成熟（Microsoft TIA、Meta 预测式选择、Gradle Develocity、Nx affected、Bazel 缓存），
   但**没有面向游戏引擎的生产级 TIA**——因为**资产 GUID 变更不落在代码 diff 上**，代码 diff 驱动的选择会整片漏掉美术改动。
   C9 的差异点就是把影响图的键从「代码」扩到「**代码 + 资产 + 场景**」。[L2/L3]

4. **三个代码级阻塞必须先修**（§3，均已本轮实测确认到文件与行）：协议硬绑方格语义、游戏模型 RNG 是桩、误删只能导出副本不能原地回滚。
   不修这三条，C8/C9 写得再好也只是纸面。

5. **反幻觉不是附加功能，是「视觉多模态」能否开口的前提。** VLM 物体幻觉已被量化：POPE 基准发现模型对「图里有没有 X」的探针**约 99% 回答 yes**；
   典型物体幻觉率 **30–50%**；LLaVA-1.5-7B 的 CHAIRs ≈ **0.37**（37% 的描述至少含一个幻觉物体）。[L3]
   所以规则必须是：**VLM 可以提出候选，但立案前必须有工具佐证**。

6. **定价锚要换。** 免费/开源竞品（网易 Airtest·Poco、Unity Test Framework、Unreal Gauntlet）把「游戏测试工具」这个 SKU 的价格压死了。
   真正有钱的是**服务预算**（外包 QA $15–50/测试员·小时；Keywords Studios 2023 营收 €780M，其中 QA+本地化约 40–45%）与**事故保险**
   （Cyberpunk 2077 直接退款 $10.65M + 预估额外损失 ~$38.34M，来自审计报表）。[L2/L3]
   → **按「省下的测试员时数」和「避免的事故」计价，不要按「别的测试工具多少钱」计价。**

---

## 1. 本轮实测的真实底座（L0，可复跑）

> 命令与结果均为本轮在 `D:/ai_project/Codex workspace/playranger` 实跑，不是引用旧文档。

| 项 | 实测结果 | 复跑命令 |
|---|---|---|
| 类型检查 | 通过，无输出 | `npm run typecheck` |
| 单元/集成测试 | **29 个文件、186 项全部通过**，17.58s | `npm test` |
| 源码规模 | runner 5,206 行；packages+apps 合计 **5,973 行 TS** | `wc -l` |
| Git 状态 | HEAD `5549a53`（release: v0.1.0），**工作树 dirty**：16 改 + 4 新文档未提交 | `git status --short` |
| CLI 命令面 | 24 条子命令（demo/doctor/config/errors/list/clean/explore/campaign/replay/report/repair/determinism/tune/preflight/evaluate-model/capture-visual/visual-review/check-change/l6/repro/patrol/docs-snapshot/docs-history/docs-restore-copy/project-memory） | `npm run cli -- --help` |
| 包名/命令名 | `playranger`，bin 同时提供 `playranger` 与 `playranger-cli`；**CLI 帮助里产品名写作「PlayRaanger」**，兼容名 PlayRanger | `package.json` |

**口径修正**：`AUDIT-2026-11-10.md` §4 写的是「25 个测试文件、132 项」。本轮实测是 **29 文件 / 186 项**——代码已增长，旧数字过期。引用时以本轮为准。

---

## 2. 证据基线增补（T2 §1 之外，本轮新核实）

> 只列**能改变决策**的新证据。厂商挂牌价一律标「厂商口径」，不当市场价。

### 2.1 钱在哪里（付费意愿）

| 事实 | 数字 | 等级 | 来源 |
|---|---|---|---|
| 外包 QA 巨头的真实营收 | Keywords Studios €510M(2021) → **€780M(2023)**；Globalize（QA+本地化）约占 40–45% → **≈€300M+/年** 的 QA 类服务 | **L2（上市公司财报，本表最硬的一档）** | slator.com 榜单 + 财报转述 |
| 一次翻车发行的代价 | Cyberpunk 2077：**直接退款 $10.65M** + 预估额外退款/销售损失 **~$38.34M**；2021Q1 净利 −65%，市值一度跌 ~75% | **L2（审计报表派生）** | CDPR FY2020 业绩报道 |
| 玩家研究（非 bug）订阅价 | PlaytestCloud **$1,175/月**（120 视频 token/年）、Advanced **$3,075/月**、企业定制 | L2（厂商公布价） | playtestcloud.com/pricing |
| 性能/兼容（中国市场实价） | 腾讯 PerfDog 年包 **¥3,000（3,000 分钟）→ ¥39,999（不限）**；WeTest 云真机 **≈¥1/分钟**；腾讯兼容性包 **¥7,000–20,000/次**（Top-100 安卓 × 20–50 分钟） | L2（厂商公布价） | wetest.qq.com、cloud.tencent.com 购买指南 |
| 云真机（海外官方价） | AWS Device Farm **$0.17/设备·分钟** 或 **$250/月·槽位**；Firebase Test Lab **$5/物理设备·小时**、$1/虚拟 | L2（官方定价页） | aws.amazon.com、firebase.google.com |
| 崩溃/QoE 订阅（真实成交价） | Backtrace(Unity) **¥4,080–8,160/席位·年**（按平台覆盖，含 100 万错误/月，有免费档）；Sentry **$26/月 Team、$80/月 Business**；GameAnalytics **$299/$499/$99 月** | L2（厂商公布价） | unity.cn/product/backtrace、sentry.io/pricing |
| 自动测试工具的**价格天花板** | GameDriver：个人/教育免费；团队付费（**价格见 §2.4 冲突项**）。网易 **Airtest/Poco、Unity Test Framework、Unreal Gauntlet 全免费/开源** | L2 | gamedriver.io、各官方文档 |
| QA 不足的自认比例 | modl.ai 调查（n≈300 美国开发者）：**77% 承认 QA 不足**；**70.3% 从未发布过无 bug 的游戏**；50% 说 QA 预算跟不上复杂度；**94% 认为 AI 是 QA 未来，但只有 18% 准备好** | **L4（由 AI-QA 厂商自己做的调查，营销邻近，需谨慎）** | modl.ai 调查转述 |
| AI 辅助的真实反效果 | Stack Overflow 2025（n≈49,000）：**66%** 最烦「几乎对但不对」；**45%** 说调试 AI 代码更费时 | **L3（大样本一手调查）** | SO Developer Survey 2025 |
| AI 让人**误判自己更快** | METR RCT(2025)：16 名资深开发者、246 个任务——用 AI 实际**慢 19%**，但自认为**快 20%** | L3（RCT，n 小；METR 自承 2026 复现偏弱） | METR |
| AI 生成代码的质量证据 | Perry et al.(Stanford, ACM CCS 2023)：47 人，AI 组在 5 项任务中 **4 项写出更不安全的代码，且自认为更安全** | L3（同行评审） | arXiv:2211.03622 |
| 代码churn 上升 | GitClear 6.23 亿次变更：重复块自 2023 **+81%**，重构/移动行 21%→3.8% | **L4（GitClear 自家 CEO 承认方法学可能高估重构下降，有争议）** | GitClear 报告转述 |

### 2.2 回归侧的硬事实

| 事实 | 数字 | 等级 | 来源 |
|---|---|---|---|
| flaky 的真实占比 | Google 公布：**~16% 的测试表现出 flakiness**，**~1.5%/次执行**，flakiness 造成 **~84% 的 绿→红 翻转** | **L3（Google 一手发表）** | Micco 2016 / Listfield 2017 |
| flaky 的钱 | Microsoft 约 **$1.14M/年** | L4（二手转述） | BrowserStack 报告页 |
| TIA 的生产标准 | Meta 预测式测试选择（2018）：梯度提升树；生产门槛 = **正确预测 >95% 结果**，且对 **>99.9% 的致回归 diff 至少选中 1 个会失败的测试** | **L3（Meta 工程博客一手）** | engineering.fb.com |
| Microsoft TIA 机制 | 维护 测试↔代码 映射；选择「受影响 + 曾失败 + 新增」；未知文件类型**回退全跑**；**周期性全跑刷新映射** | L2（官方文档） | learn.microsoft.com |
| 变异测试的两个部署障碍 | Google TSE 2022《Practical Mutation Testing at Scale》：**计算成本** 与 **无效变异体（equivalent mutants）** | L3（论文） | computer.org |
| 自动二分 | `git bisect run <script>`：退出 0=good、1–124/127=bad、125=skip；**要求脚本确定性，flaky 会直接毁掉二分** | L2（官方文档） | git-scm.com/docs/git-bisect |
| 特征化测试的固有代价 | Feathers《Working Effectively with Legacy Code》(2004)：改动前先把现有行为固化成基线。**已记录的局限：会把既有 bug 一起锁死** | L3（专著） | — |
| AAA 侧的量级参照 | EA SEED：Battlefield V 案例 **601 个 feature ≈ 50 万人工测试小时 ≈ ~300 人年** | L3（EA 官方） | ea.com/seed |
| 好奇心驱动探索的学术根 | Pathak et al. ICM(ICML 2017)、Burda et al. RND(ICLR 2019)、Bellemare et al. CTS(NeurIPS 2016)；游戏测试侧 Wuji(ASE 2019, 网易)、**Gordillo et al.「Improving Playtesting Coverage via Curiosity Driven RL Agents」(IEEE CoG 2021, EA SEED)** | L3（论文） | arXiv / EA SEED |

### 2.3 资产/方块侧的硬事实

| 事实 | 内容 | 等级 | 来源 |
|---|---|---|---|
| Unity 引用身份 | 引用是 **{GUID, localFileID}** 对，存在 `.meta`；`.meta` 未随资产移动/提交 → Unity 重生成 GUID → 所有 prefab/scene 引用变 Missing | L2（官方） | learn.unity.com、docs.unity3d.com AssetMetadata |
| 洋红色（magenta）的含义 | Unity **文档化的默认 error shader**：shader 缺失/编译失败/不兼容（如 Built-in 材质放进 URP） | L2（官方手册） | docs.unity.cn shader-error |
| 占位资产扭曲试玩 | Unity 官方博文《The placeholder asset problem》承认 programmer art 会影响试玩判断 | L2（官方博文） | unity.com/blog |
| Unreal 的断链形态 | 移动/重命名留下 **Redirector**，未修会导致 cook 失败（`LogCook`）与打包缺失；`TSoftObjectPtr`/字符串路径资产**不被自动 cook** → 运行时 `nullptr` | L2（官方 Data Validation 文档 + 社区案例） | dev.epicgames.com |
| Godot 的断链形态 | 每个导入资产有 sidecar `.import` 映射到 `.godot/imported/*` 与 `uid://`；未提交/在编辑器外移动 → 引用断；外部加载的图在编辑器正常、导出后失败 | L4（社区分析，未见官方专页） | CSDN 分析 |
| 现有校验工具（真实存在） | Unity：**Project Auditor**（官方静态分析）、**Odin Validator**（缺引用/缺脚本/prefab 断链/无效材质）、Missing References Finder、`unity-meta-check` GitHub Action；Unreal：**Data Validation 插件**（继承 `UEditorValidatorBase`，可 `-run=DataValidation` 进 CI）、Lyra 的 `UContentValidationCommandlet` | L2（官方/商店页） | 各官方页 |
| **真实空白** | Godot/Web **无一方「缺资产校验器」**；且上述所有工具查的都是「引用断了」，**没有一个查「压根没引用美术、直接生成了图元」** | 本轮判断（基于上述工具文档面） | — |

### 2.4 一处必须并列呈现的冲突（示范 T2 §6.2 双源规则）

**GameDriver 团队版价格，两个来源不一致：**

| 来源 | 说法 | 等级 |
|---|---|---|
| 本仓库 `RESEARCH-2026-11-10.md` R02（直接读 `www2.gamedriver.io/en-us/pricing`） | Starter：5 节点起、**$200/节点·月**、按年计费 → 算术下限 **$1,000/月、$12,000/年** | L2（本轮直接抓取页面） |
| 本轮外部检索 | 「entry **$150/月**，企业定制」 | L4（第三方汇总页） |

**处理**：按 T2 §6.2，**并列呈现 + 降低置信度，不择优**。标签 `CONFLICT`。
**动作**：任何对外报价页在引用竞品价格前，必须重新抓一次官方定价页并记录抓取时间；**不得**把 $150/月 写进材料。

---

## 3. 三个代码级阻塞（先修，否则 C8/C9 全是 PPT）

> 每条都给：实测证据（文件:行）→ 为什么阻塞 → 改法 → 验收。等级均为 **L1（本仓库事实，可 grep 到行）**。

### B1 协议硬绑方格语义 —— 泛化的总闸

**实测证据**（`packages/protocol/src/index.ts`）：
- L26 `PositionSchema`：`x: int().min(0).max(8)`、`y: int().min(0).max(6)` → **写死 9×7 网格**
- L39 `chests: z.array(ChestSchema).length(2)` → **写死恰好 2 个宝箱**
- L32–45 `GameStateSchema`：`coins / chests / hasKey / walls / scenario:["normal","duplicate-reward","blocked-route"]` → **全是这一款夹具的词汇**
- L80 事件类型：`["moved","blocked","reward","noop","key","exit","wait"]` → 同上
- `packages/runner/src/l6.ts` L9–27：`PlayerObs{x,y,z,grounded}` / `TokenObs` / `GateObs` / `PerfObs` → **第二个游戏是手写的另一个 bespoke 文件**，不是注册适配器

`AUDIT-2026-11-10.md` P1 已自认这一点：「不能把现在的自主规划/复现流程直接卖成 Unity/Unreal/任意游戏通用能力」。

**为什么阻塞 C8/C9**：C8 的资产契约要按 `objectId` 逐对象验收；C9 的影响图要把「资产 + 场景」当键。两者都要求状态协议里有**通用的对象表**，而现在的协议里只有 `chests[2]`。

**改法（分层协议，不推翻现有夹具）**：
```
CoreState（通用，所有游戏必须提供）
  version / episodeId / tick / terminated / stateHash
  objects: [{ objectId, kind, visible, position?, renderRef?, bbox? }]
  events:  [{ type, targetId?, ... }]      // type 由适配器注册，不写死枚举
  extensions: Record<string, unknown>      // 游戏专有语义
GameSpec（每款游戏一份 Zod schema，由适配器注册）
  校验 extensions；现有 coins/chests/hasKey/walls 全部迁到这里
```
`l6.ts` 随之从「bespoke 文件」变成「注册一个 GameSpec + 一个 observe/act 适配器」。

**验收**：`grid-fixture`、`grid-maze`、`l6` 三者**全部**只靠 CoreState + 各自 GameSpec 跑通；`npm test` 186 项不回退；新增一款游戏**不需要改 protocol 包**（这是唯一能证明解耦的判据）。

### B2 游戏模型没有 RNG —— 「复现包带随机种子」目前是桩

**实测证据**：`packages/protocol/src/index.ts` L107
```ts
rng: z.object({ kind: z.literal("not_applicable"), seed: z.null() }).strict()
```
即**快照里的随机源被显式声明为「不适用」**。种子只存在于策略层与调参层：`packages/runner/src/policies.ts` L13 有 `lcg(seed)`、`repro.ts` L93/L326、`tuning.ts` L53、`cli.ts` L74。

**为什么阻塞**：T2 §4 C1 与附件里的核心承诺都写着「初始状态 + **适用时的随机种子** + 完整动作序列」。当前**游戏模型本身无随机**，所以这个承诺在夹具上恒为「不适用」——一旦接入任何有掉率/生成/暴击的真实游戏，复现包就少了最关键的一半，「确定性重放」会失效。

**改法**：`Snapshot.rng` 改为
```
rng: { kind: "seeded-lcg" | "xorshift" | "engine-native" | "not_applicable",
       seed: number | string | null,
       state: string | null }     // 可导出的 RNG 内部状态，用于 t-1 帧注入
```
`policies.ts` 的 `lcg` 提升为唯一事实源并注入游戏模型；`kind:"not_applicable"` 保留为**显式合法值**（无随机的游戏就该这么写），但必须由适配器主动声明，不能作为默认。

**验收**：造一个「掉率受 RNG 驱动」的最小夹具，同 seed 连跑 3 次结果字节一致；不同 seed 结果不同；`determinism` 命令把 seed 打印进结论；**故意改 seed 后重放必须失败**（证明 seed 真的在链路上）。

### B3 误删只能「导出副本」，用户要的「一键回滚」没有落点

**实测证据**：
- CLI 帮助原文：`docs-restore-copy … **仅导出新的恢复副本，不覆盖原文件**；未快照内容不能找回`
- `packages/runner/src/document-vault.ts` L165 `restoreDocumentCopy(...)` —— 只有 copy 语义
- `PATROL-AND-VAULT.md` §4 自认：「不能找回第一次快照之前误删的文件」「同盘，不能防硬盘损坏/整机丢失/勒索」
- `LEARN-2026-11-10-cross-review.md` §2.2 **已经设计好了解法但没实现**

**为什么阻塞**：用户明确要求「类似 Git 一样，有本地记忆功能，可帮助项目文档误删回滚」。现在的动作是「导出到另一个目录，再手工拷回去」——多一步手工，正是误删场景里最容易再出错的一步。

**改法**（直接采用 LEARN §2.2 已设计的三前置条件，不另发明）：
1. 保留默认只读导出（安全语义不变）；
2. 新增显式 `--overwrite`，且必须满足：
   - 前置校验快照对象哈希，坏块拒绝；
   - 覆盖前校验目标文件**当前哈希 == 删除时记录的哈希**，不一致则拒绝（防并发覆盖）；
   - **先把当前版本再快照一次**，再写入（可反悔）；
3. 新增 `memory undo`（回滚最近一次自动快照前状态，保留「回滚前」快照）与 `memory watch <dir>`（删除事件 → 5s 内提醒 → 交 Buddy 弹一句）。

**验收**（必须字节级，不靠「看起来一样」）：快照 → 删除原文件 → `--overwrite` 恢复 → **sha256 与快照前一致**；并发场景（恢复期间文件被改）必须拒绝；`undo` 之后再 `undo` 可回到覆盖前。

---

## 4. C8 资产真值与精确指向（反方块化 + 指哪打哪）

> 对应用户原话：「真实的游戏环境场景生成后接入真实游戏环境全部都变成了方块……我做游戏设计开发却不能指哪打哪，我不想做就不要硬改硬加。」
> 对应 `RESEARCH-2026-11-10.md` §4 第 5 条。**优先级：P1**（频率高、可自动判定、且是真实市场空白）。

### 4.1 根因排序（先分清是哪一种「方块」）

**「方块」有五种完全不同的成因，混为一谈就会开错药。** 按本轮核实的证据排序：

| # | 根因 | 机制 | 谁负责查 | 等级 |
|---|---|---|---|---|
| 1 | **代码直接生成图元，压根没打算用美术** | `GameObject.CreatePrimitive` / `add.rectangle()` / `fillRect` / 默认 StaticMesh —— 引擎**忠实地**渲染出方块，因为引用图里没有「意图中的美术」 | **无人负责（真实空白）** | L2/L3 |
| 2 | **资产在，接线断了（Unity）** | `.meta` 未随资产移动/提交 → GUID 重生成 → prefab/scene 全变 Missing；洋红 = 文档化的 error shader | Project Auditor / Odin Validator | L2 |
| 3 | **资产在，没进包（Unreal）** | Redirector 未修 → cook 失败；`TSoftObjectPtr`/字符串路径不被自动 cook → 运行时 `nullptr` | UE Data Validation | L2 |
| 4 | **资产在，导入侧断了（Godot/Web）** | `.import`/`uid://` 缺失；Phaser/Pixi 纹理按字符串 key 寻址，key 不匹配 → 静默回退 | **无一方工具** | L4 |
| 5 | **字体子集缺字** | 构建期 charset 少字 → 实机方块字 | C5 Eyes（T2 已覆盖，真抓到 11 个缺字） | L1 |

**关键判断**：用户抱怨的是 **#1**，而市面上所有工具都在查 #2–#4。这就是 C8 存在的理由。

### 4.2 检测面

资产契约表、图元指纹、引用闭包、导入设置、编辑器↔打包清单差分、error shader/error material、字形覆盖清单、运行时对象↔屏幕矩形映射。

### 4.3 典型检出（每条都可自动判定，不靠审美）

- `obj "player"` 的契约要求 sprite，实际 `renderRef` 解析到引擎默认图元 → **FAIL**
- 4 张 2048² 未压缩贴图进 Resources → WebGL data 12.6MB → 21.1MB（门 14MiB）→ **FAIL**（T2 §4 C2 已真抓）
- `ProjectSettings/TagManager.asset` 的 `tags: []` → 全仓 `CompareTag("Enemy")` 恒 false → 代码看着对、判定就是不生效（T2 已真抓）
- FBX 导入材质开关属性不落地（`EnableKeyword` 读回 false）→ 角色变黑剪影（T2 已真抓）
- 字体子集缺 11 字（漆/刮/邵/岚/帽/摞/椅/疲/罕/柯/肋）→ 实机方块字（T2 已真抓）
- `Hidden/Universal/HDRDebugView shader is not supported on this GPU` → 特定 GPU 上洋红/黑（本轮 L0 真抓）
- `TemplateData/favicon.ico` **404** → 发布资源缺失（本轮 L0 真抓，2 次）

### 4.4 解法（7 种，可独立落地）

1. **资产契约（Asset Contract）**：每个应带美术的对象声明 `objectId → 必需资产种类 + 路径/哈希`。**违反即 FAIL，不是 WARN。** 契约由**人**写，工具只执行——这是「我不想做就不要硬改硬加」的技术落点：如果契约里写「本项目就是方块生态」，门就是绿的。
2. **占位指纹（Placeholder Fingerprint）**：识别引擎默认图元/默认材质/占位网格的**签名**（Unity 默认材质 GUID、`CreatePrimitive` 网格名、UE `/Engine/BasicShapes/Cube`、Phaser 缺纹理 key）。命中即报「这里是占位，不是美术」。
3. **失败即响的加载器（Fail-Loud Loader）**：把「静默回退到方块」改成「抛错 + 记录 objectId」。方块的根源是**静默回退**，让它响，问题就自己浮出来。
4. **引用闭包扫描（Reference Closure）**：GUID/路径断链、`.meta` 缺失、Redirector、`.import`/`uid`、atlas frame 名、Animator 空引用。
5. **编辑器↔打包清单差分（Cooked Manifest Diff）**：编辑器引用到的资产集合 **减去** 打包产物里的资产集合 = 「编辑器正常、发布方块」的**精确清单**。这是根因 #3 的唯一可靠查法。
6. **错误材质捕获（Error Material Capture）**：洋红像素占比 + 材质级 error shader 标记 + console 的 `shader is not supported` 行，三者对齐。
7. **精确指向（Grounding，三层，逐级降级）**：
   - **T1 名字接地**：`observe()` 必须为每个可渲染体返回稳定 `objectId`；`act({targetId})` **按 id 解析，不按坐标猜**。（现有协议 L15 已有 `targetId` 字段，但语义未强制到「每个可渲染体都有」。）
   - **T2 屏幕接地**：截图坐标 → 对象。Unity `Camera.ScreenPointToRay` + `Physics.Raycast`；UE `DeprojectScreenPositionToWorld` + line trace；Godot `project_ray_origin/normal` + `intersect_ray`；Web `document.elementFromPoint` / canvas 命中钩子。
   - **T3 引擎接地**：**Unity MCP（官方，2026 已发布，可读场景层级/console、管资产与脚本、可用 C# 注册自定义工具）**；**Unreal Remote Control API（官方插件，HTTP/WebSocket 暴露任意 Blueprint/Python 可见属性与函数）** + Python Editor Scripting；Godot 远端。
   **没有 T3 就没有真正的「指哪打哪」**——手写适配器（现在的 `l6.ts`）永远追不上真实项目的对象数量。

### 4.5 高效组合

| 组合 | 产生的能力 |
|---|---|
| 1 + 2 | **「方块即失败」门**——把审美争议变成一条可执行断言。这是给用户最直接的答案。 |
| 3 + 2 | **静默回退归零**——不再靠事后扫描，加载时就响。 |
| 4 + 5 | **「编辑器正常 / 发布方块」自动定位**——精确到哪个资产在 cook 时掉了。 |
| 6 + C5(字形) | **可见性门**——洋红与缺字合并成「这一屏玩家能不能看懂」。 |
| 7-T1 + 1 | **按名字验收美术**——`assert obj("player").renderRef == "assets/player/hero.png"`。 |
| 7-T2 + C1(复现) | **从截图坐标直接生成复现用例**——用户在截图上点那个方块 → 拿到 objectId → 生成 repro。 |
| 7-T3 + C2(Preflight) | **不开编辑器做资产体检**——走引擎远端 API，60 秒出结论。 |
| 1 + 4 + 5 + 7 | **资产真值台账（Asset Truth Ledger）**：每个可渲染体一行——契约 / 解析到的资产 / 哈希 / 被谁引用 / 打包产物里有没有 / 像素是否占位。**跨构建可 diff。** |

### 4.6 组合后的新能力（这才是能卖的）

**「美术接线验收单」+「点一下就锁定对象」**

- 对每个应有美术的对象输出：契约 → 实际解析资产 → 哈希 → 引用位置 → 打包产物是否包含 → 像素是否占位 → 一句话结论（接线正常 / 断在哪一环 / 怎么修 / 改动范围）。
- 用户在**截图上点一个方块** → 返回它的 `objectId`、它的契约、它的接线失败点、以及**最小修法**。这就是「指哪打哪」的字面实现。
- 跨构建 diff 台账 → 「这次改动让 3 个对象从『已接线』退化成『占位』」，直接进 C9 的门。

### 4.7 验收判据

- 注入 **10 个已知方块事故**（缺 `.meta`、断 GUID、未 cook、缺字、error shader、图元代替 sprite、atlas frame 名错、纹理 key 不存在、材质属性未落地、Resources 未压缩）→ **拦截 ≥ 9，误报 ≤ 1**。
- **契约违反必须 FAIL，不得降级为 WARN**（这是产品立场，不是可调参数）。
- 精确指向：在有 T3 引擎接地的项目上，给定截图坐标返回正确 `objectId` 的准确率 **≥ 95%**。
- **无接地能力时必须显式输出 `GROUNDING_UNAVAILABLE` 并停止，不得从像素猜对象。**
- 单次资产体检 **≤ 60s**（对齐 T2 C2 的秒级子集口径；本项目 55 门全量普查 26 分钟，所以必须是子集）。

### 4.8 绝不做什么

1. **不由工具决定美术风格。** 契约由人写。用户要方块生态，门就该绿。工具只回答「**你要的东西接上了没有**」，不回答「**你该要什么**」。
2. **不把「看到方块」直接写成「GUID 错了」。** `RESEARCH` R07 已明确：原始素材、prefab、材质、shader、LOD、打包、运行期加载**必须分别检查**。
3. **不宣称覆盖所有引擎。** Godot/Web 无一方校验器（§2.3），本轮**未验证**自建扫描器的准确率。

---

## 5. C9 回归爆破半径（一改全是新问题）

> 对应用户原话：「一个问题需要反复改，改了一个问题新问题又出现了，把原来没问题的改错了，还一直改不好，一改全是新问题。」
> 对应 `RESEARCH-2026-11-10.md` §4 **第 1 条**。**优先级：P0**（与 T2 的 C1 并列最高）。

### 5.1 根因排序

| # | 根因 | 证据 | 等级 |
|---|---|---|---|
| 1 | **没有「变更 → 受影响测试」的映射**，所以每次只能全跑或凭感觉跑 | 通用软件已有 TIA（Microsoft/Meta/Develocity/Nx/Bazel），但**没有面向游戏引擎的生产级 TIA**：资产 GUID 变更不落在代码 diff 上 | L2/L3 |
| 2 | **噪声压过信号**：绿→红 里 **~84% 是 flaky**，所以「又红了」常常不是真回归 | Google 公布 ~16% 测试有 flakiness、~1.5%/次执行 | L3 |
| 3 | **没有特征化基线**，legacy 行为的「原本正常」从来没被机器记录过，只能靠记忆 | Feathers 2004；本仓库的 `change-guard.ts` 是这个方向的雏形，但必需检查是**静态清单**，不是从影响图推导 | L1/L3 |
| 4 | **静态依赖图有系统性盲区**：动态派发、DI、字符串键资产加载、反射 | 公认局限；正好对应 UE 软引用不被 cook 的失效模式 | L2/L4 |
| 5 | **AI 生成代码抬高了 churn**，而 flaky + 非确定性会同时毁掉二分与冻结断言 | GitClear 重复块 +81%（**方法学有争议**）；Stanford CCS 2023 同行评审：更不安全且自认更安全；METR RCT：实际慢 19% 自认快 20% | L3/L4 |
| 6 | **修复本身没有范围报价**，所以「改一处」的真实代价在改之前不可知 | 本仓库 `repair.ts` 已限定单文件白名单，但**不输出影响面** | L1 |

### 5.2 检测面

代码依赖图、资产引用图、场景/prefab 依赖、测试↔代码↔资产映射、特征化基线（状态轨迹哈希 / 事件时间线 / console 时间线 / 帧时间分布 / 结构截图哈希）、flaky 历史、变异分。

### 5.3 解法（8 种）

1. **变更影响图（Change Impact Graph）**：TS 侧用 `dependency-cruiser`（规则校验 + CI，查环与孤儿）、`madge`（查环）、`ts-morph`（AST 级）；引擎侧加**资产引用图 + 场景/prefab 图**。输出：受影响模块 / 测试 / 资产 / 场景。**动态派发盲区必须显式标 `UNRESOLVED`，不得声称完备。**
2. **测试影响分析（TIA）**：按 Microsoft 文档化设计——维护 测试↔代码↔**资产** 映射；只跑「受影响 + 曾失败 + 新增」；未知类型**回退全跑**；**周期性全跑刷新映射**。**差异点：把映射键扩到资产 GUID + 场景路径**，这是游戏引擎缺失的那一块。
3. **特征化基线（Golden Master）**：改代码**之前**先把当前行为固化成基线（Feathers 2004）。**必须配对一份「已批准异常」清单**，否则会把既有 bug 一起锁死——这是该技术**已记录的局限**，不能藏。
4. **自动二分**：`git bisect run <script>`，脚本就是冻结断言。退出 0=good / 1–124,127=bad / 125=skip。**前提是确定性**——这正是 B2（RNG 种子）必须先修的原因。
5. **变异测试（Mutation Testing）**：TS 侧 `Stryker`。它回答的是「**你的回归网真的会红吗**」——一个没有断言的测试可以覆盖率 100% 而变异分 0%。代价：每个变异体跑一遍全量；存在杀不死的 equivalent mutant。Google TSE 2022 点名**计算成本**与**无效变异体**是两大部署障碍 → **只对关键模块开，并设变异分门**。
6. **flaky 三态隔离**：3 连败隔离 / 2 连通过解除（**本仓库已实现**），并把 flaky 率作为**一等公民指标**呈现——因为 ~84% 的绿→红 是噪声，不扣噪声就没法谈回归。
7. **修复候选并列 + 范围报价**：Healer 出 2–4 个候选（T2 已定），每个候选**附爆破半径**（影响几个模块 / 几条用例 / 几个资产）与「触及哪几条冻结断言」。**永不自动合入。**
8. **改动闸门（Change Guard）升级**：现有 `change-guard.ts` 已能拦「越权文件 / 超预算 / 必需检查未跑 / 原本通过的检查退化」。升级为：**「必需检查」从影响图推导，不再是静态清单。**

### 5.4 高效组合

| 组合 | 产生的能力 |
|---|---|
| 1 + 2 | **只跑受影响的测试**——从小时级降到分钟级 |
| 3 + 4 | **「哪一次提交弄坏的」自动定位**——用 golden master 当 bisect 脚本 |
| 2 + 6 | **可信的门**——先扣掉 flaky 噪声，再谈回归 |
| 5 + 3 | **证明回归网真的能网住**——对 golden master 做变异测试 |
| 1 + 8 | **越权即拒**——必需检查由影响图推导，改到哪儿就必测到哪儿 |
| 7 + 1 | **修复候选带报价**——「这个补丁影响 3 模块 12 用例 2 场景」 |
| 2 + B2(种子) | **确定性 TIA**——有种子才有可复跑的选择正确性验证 |
| 1+2+3+4+5+6+8 | **回归防火墙（Regression Firewall）** |

### 5.5 组合后的新能力

**「一次改动进来，先告诉你它会炸多大」**

改动**执行前**给出：
- 爆破半径：受影响模块 / 测试 / 资产 / 场景，以及**显式的 `UNRESOLVED` 动态盲区**；
- 必需检查清单：**从影响图推导**，不是静态列表；
- 风险报价：预计分钟数 + 触及哪几条冻结断言；
- 回滚点：Archivist 快照 id（与 B3 打通）。

改动**执行后**给出：
- `introduced / persistent / notObservedThisRun` 三态差分（**本仓库 patrol 已实现三态**）；
- flaky 已扣除后的真实回归清单；
- 「原本通过、现在退化」的项 → **硬阻断**。

这就是对「一改全是新问题」的正面回答：**你再也不会盲跑，而「原本正常」是一条机器可校验的不变量。**

### 5.6 验收判据

- **影响图召回**：注入 10 个已知回归，影响图必须包含真正肇事模块 **≥ 9/10**；未覆盖的动态派发点**必须显式标 `UNRESOLVED`**（漏标即不合格）。
- **TIA 选择正确性**：被选中的测试集合必须包含**所有**会失败的测试（**漏选 = 0，这是硬门**），同时选择率 **≤ 40%**（否则没有省时价值）。对齐 Meta 的生产门槛口径（>95% 结果预测、>99.9% 致回归 diff 至少选中 1 个失败测试）。
- **二分定位**：在 20 次提交历史里定位肇事提交，**确定性前提下准确率 100%**；flaky 存在时必须报 `BISECT_UNRELIABLE` 而不是给错答案。
- **变异分**：关键模块 mutation score **≥ 70%**；**「无断言测试」必须被检出**。
- **flaky**：3 连败隔离 / 2 连通过解除；报告中 flaky 率**必须显式呈现，不得计入回归**。
- **基线诚实**：golden master 锁定的既有 bug 必须出现在「已批准异常」清单里，**不得静默变成「正常」**。

### 5.7 绝不做什么

1. **不宣称影响图完备**——静态图漏动态派发/DI/字符串键加载/反射，这是公认局限。
2. **不把特征化基线当正确性**——它只证明「和以前一样」，不证明「对」。
3. **不为绿而放宽阈值**（T2 Guard 已有此约束，保持）。
4. **不自动合入修复**（T2 §12 已有，保持）。
5. **不用测试数量当成果指标**——186 项通过 ≠ 会红。变异分才是。

---

## 6. 跨线组合层：组合之后才出现的新能力

> T2 §4 只做了**线内**组合（C1 的 1+5、1+2、2+4、3+1）。用户问的「高效组合之后又可以实现什么样的新功能」，
> 真正的答案在**跨线**。这一层 T2 完全没有，是本轮第二项主交付。

| 编号 | 组合 | 新能力（线内组合做不出来的） | 为什么必须跨线 |
|---|---|---|---|
| **X1** | C8 资产契约 × C1 复现 × Archivist 快照 | **方块事故一键归因 + 可回滚**：检出占位 → 生成 repro → 修前快照 → 修 → golden master 回归 | 单独 C8 只能报「这里是方块」，无法证明修好了 |
| **X2** | C9 影响图 × C2 Preflight × Guard 门 × Archivist | **提交前 60 秒风险报价单**：一句话 =「本次改动影响 3 模块 12 用例 2 场景，预计包体 +2.1MB，2 个贴图无导入档，建议跑这 14 条检查，回滚点 snapshot-xxx」 | **最可卖的单一产物**；四个来源各自都只有一半信息 |
| **X3** | C5 Eyes(VLM) × C8 资产契约 × FactChecker | **视觉观察必须有工具佐证**：VLM 说「这里是方块」→ 必须被占位指纹/契约 corroborate 才能立案 | VLM 物体幻觉 30–50%（POPE/CHAIR），单独用必然制造误报 |
| **X4** | C1 复现语料 × C9 变异测试 × Guard | **回归网自检**：向复现语料注入变异，证明网真的会红 | 让「我们有 186 个测试」变成「我们的网能抓住 X% 的注入回归」 |
| **X5** | Archivist watch × Buddy 桌宠 × 学习 | **误删 5 秒提醒 + 一键回滚**：删除事件 → Buddy 弹一句 → `memory undo` → sha256 校验字节一致 | 用户明确要的能力；现在只有「导出副本」（B3） |
| **X6** | C3 Matrix × C4 Perf × C9 TIA | **跨端回归只跑受影响端**：影响图加设备/GPU 维度 | 否则三端全跑，15 分钟门槛守不住 |
| **X7** | 全部 × FactChecker | **每条结论带 L0–L5 来源 + 置信度 + 强制非空「未知」段** | 不是功能，是**前提**（T2 §6） |

**判断**：X2 是**第一优先**——它把 C8/C9/C2/Archivist 四条线的产出压成一句人话，是演示时唯一能让主创立刻听懂的东西。X3 是**诚实底线**——没有它，「视觉多模态」就是误报制造机。

---

## 7. Agent 团队：11 → 14 工位

> 沿用 T2 §5 原则与 `LEARN` R5 修订：**称「流水线模块 + 人工裁决」，不称自治代理**。角色数量不是卖点，交接契约才是。

### 7.1 新增三个工位

| 工位 | 一句话职责 | 只交这一种 artifact | 判据 | 失败语义 | 绝不做什么 |
|---|---|---|---|---|---|
| **Wiring** | 资产契约符合性、占位指纹、引用闭包、cooked 清单差分 | `assets.json` | 每条结论可回溯到契约条目或扫描器输出 | `ASSET_CONTRACT_VIOLATION` | **不决定美术风格**；不把「看到方块」直接写成 GUID 错 |
| **Grounder** | objectId ↔ 屏幕矩形 ↔ 引擎句柄 的三层接地 | `targets.json` | T1/T2/T3 分级标注，坐标→id 准确率可测 | `GROUNDING_UNAVAILABLE` | **不单凭像素猜对象**；无 T3 时不假装有 |
| **Radius** | 变更影响图 + TIA 选择 + 必需检查推导 | `impact.json` | 漏选 = 0；动态盲区显式 `UNRESOLVED` | `IMPACT_INCOMPLETE` | **不宣称完备**；漏选一个真失败测试即整份作废 |

### 7.2 升级四个既有工位

| 工位 | 升级内容 | 依据 |
|---|---|---|
| **Guard** | 「必需检查」改为从 `impact.json` 推导，不再静态清单；三态差分 + flaky 扣除后判定 | §5.3-8、§5.4 |
| **Archivist** | 新增 `--overwrite`（三前置条件）、`memory undo`、`memory watch`；采用 **Cline shadow-Git 模式**（见 §9） | B3、§9 |
| **Buddy** | 从「产品设计」落到**具体技术形态**（见 §8） | §8 |
| **FactChecker** | 新增 **VLM 佐证规则**：任何视觉 claim 必须有工具级 corroboration 才能立案；冲突双源**并列呈现**（§2.4 是活例） | X3、§11 |
| **学习** | 每条学到的启发式带 `lastVerifiedBuild` + 过期条件，**使用前必须重验**（见 §10） | §10 |

### 7.3 完整流水线（含新工位）

```
Scout(玩家日志/工单/商店评论)
   → Conductor(排 DAG、预算)
   → Radius(改动进来先算爆破半径 → 必需检查清单 → 回滚点)      ← 新，前置
   → Repro(最小复现, 连跑 3 次同结论)                            ← T2: 必经节点
   → Oracle(不变量/契约/预算/视觉/日志 五类裁判)
   → Wiring + Grounder(若涉及资产或需要按对象定位)                ← 新
   → Profiler / Eyes(若性能或视觉类)
   → FactChecker(每条结论核证; VLM claim 必须工具佐证)            ← 升级
   → Healer(2–4 候选补丁 + 每个附爆破半径报价, 隔离目录)          ← 升级
   → Guard(只跑受影响测试; 三态差分; flaky 扣除; 原本通过退化=硬阻断) ← 升级
   → Archivist(快照 + 决策账本 + undo 点)                        ← 升级
   → Buddy(一句话 + 3 条证据)
   → 人工裁决 → 合并 / 退回
```

**两个关键约束**（T2 已有，保持）：没有可复现不进 Healer；任何层不得修改验收规则。
**新增约束**：**Radius 在 Repro 之前**——先知道炸多大，再决定要不要修。

### 7.4 套餐更新（对齐 T2 §5.3）

| 套餐 | 组合工位 | 卖给谁 | 一句话 | 定价形态 |
|---|---|---|---|---|
| **A. 单人日包** | Preflight + Archivist + Buddy + **Wiring(契约版)** | 独立开发者 | 「别让我一天炸两次构建、别让我删了文档找不回、别让我打开游戏全是方块」 | $19–39/月 |
| **B. 回归包** | **Radius** + Matrix + Perf + Guard + Repro | 5–30 人团队 | 「每次更新别再手工回归一周，也别再一改全是新问题」 | $49–99/席位·月 |
| **C. 冲刺包** | Eyes + Data + Cert-Preflight + **Wiring(全量台账)** + 证据归档 | 上线前 4–8 周工作室 | 「一次认证/一次本地化/一次美术接线别再翻车」 | $5k–20k/项目 |
| **D. 引擎接入（新）** | **Grounder(T3)** + 适配器工程 | 有 Unity/UE 真实项目的团队 | 「把你自己的游戏接进来，而不是看我们的夹具」 | 一次性 $3k–8k + B/C 订阅 |

**为什么加 D**：B1 修好后，接入是真实人时成本，且是**唯一能证明不是玩具**的动作。`AUDIT` 优先后续第 2 条已经指向这里。

---

## 8. 桌宠 Buddy：具体技术形态

> T2 §8 只给了「四种状态 + 三个用途 + 形态一句话」。`AUDIT` 自认「仅有最小权限产品设计，桌面驻留实现、通知/隐私与交互验收」缺失。本节补齐到可实现。

### 8.1 前人已验证的做法（不是我们发明的）

- **JetBrains 插件「IDE Desktop Pet Sprite」**：置顶浮动宠物，动画由 **Gradle sync / indexing / build / run / debug** 触发，有成功与失败表情，多显示器安全、精灵可换。**这是「宠物反映构建状态」的直接先例。** [L2 marketplace]
- **vscode-pets**（tonybaloney）：面板内像素宠物，装饰性、不反映构建；微软另有实验性 `/vscode-pet` 在 agent 工作时互动。 [L2/L4]
- GitHub `tamagotchi` topic 下存在**对 Claude Code 活动做出反应的 Windows 桌宠** → 「agent 状态宠物」这个模式已在野外存在。 [L4]

### 8.2 技术配方（全部官方文档化）

| 项 | 选择 | 依据 | 等级 |
|---|---|---|---|
| 外壳 | **Tauri**（首选）或 Electron | 两者都支持透明 + 置顶 + 无边框 + 点击穿透。Electron：`transparent:true, alwaysOnTop:true, frame:false` + `win.setIgnoreMouseEvents(true,{forward:true})`。Tauri：`decorations:false, transparent:true, alwaysOnTop:true, skipTaskbar:true` + `set_ignore_cursor_events(true)` | L2 |
| 平台坑（必须写进文档） | Electron 官方记载：透明区**本身不点击穿透**；透明窗口**不可调整大小**；**开 DevTools 时透明失效**；Windows 关 DWM 时透明失效；macOS 原生阴影在透明窗口不渲染。Tauri 在 macOS 需要 `macOSPrivateApi:true`。macOS 跨 Spaces/全屏需 `setAlwaysOnTop(true,'screen-saver')` + `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})`。`forward` 在 Linux 无效。**Windows 10 上高频切换 ignore-mouse 据报会引起系统级鼠标卡顿** | 官方文档 + 社区实测 | L2/L4 |
| 动画 | **Rive**（runtime **MIT、个人与商用免费**，自带状态机，天生适合事件驱动） | 官方 | L2 |
| 动画（备选） | Live2D Cubism SDK：开发免费，**年收入 < ¥10M JPY 的个人/小企业免出版授权费**；「Expandable Applications」永不豁免 → 对独立开发者今天可行，但**引入授权管理风险** | 官方授权页 | L2 |
| 动画（兜底） | 精灵图序列帧 | — | — |

### 8.3 设计纪律（沿用 T2 §8 并加强）

- **Buddy 是事件流的薄渲染层，不是真相源。** 它只渲染**已签名的事件记录**；动画状态**永不**作为判断依据。
- **五种状态**（`PATROL-AND-VAULT.md` §6 已定，保持）：空闲 / 运行 / 发现新问题 / 阻塞 / 等待审批。
- **只在三类时刻提醒**：新的高风险问题、任务结束、需要你决策。默认**不抢焦点**。
- **不读全屏、不录音、不运行代码、不做拟人聊天主入口**（T2 §8 已有，保持）。
- **最不可替代的用途是 `memory watch` 的误删提醒**（X5）——这是别的通知渠道给不了的时机。

### 8.4 诚实边界

**没有找到任何对照研究证明「桌宠比状态栏更能改善开发者结果」。** glanceable/ambient display 是真 HCI 领域（Matthews et al. DIS 2006《Designing and Evaluating Glanceable Peripheral Displays》；McCrickard et al. INTERACT 2001；CHI 2025 ambient noticeability 工作），其传统结论是**外围状态显示降低主动检查的注意力切换成本**——但那是「外围显示」的价值，**不是「宠物形态」的价值**。
→ **口径**：Buddy 的价值主张写成「**可一瞥的状态 + 误删时机提醒**」，**不得**写成「宠物形态提升了开发效率」。JetBrains 插件的存在证明这个模式**能出货**，不证明它**更有效**。 [L3/L4]

---

## 9. Archivist：误删回滚的真实机制

### 9.1 最强的前人先例：Cline 的 shadow Git

**Cline 维护一个与项目 Git 分离的影子 Git 仓库，在每次工具调用后提交工作区状态；能捕获 Git 未跟踪的文件；跨会话保留；恢复模式有 task+workspace / task-only / workspace-only 三种。官方文档明确警告超大仓库的存储与性能代价。** [L2 官方文档]

同类：Cursor 每个 prompt 自动建 checkpoint；Windsurf Cascade 命名 checkpoint + Revert；**Aider 每轮自动提交到真实仓库并提供 `/undo`**。 [L2/L4]

### 9.2 为什么必须是影子仓库，而不是依赖 Git

**Git 的硬边界（官方文档）**：Git 只为**曾被 `git add`/commit 的内容**存 blob。`git fsck --lost-found` 与 `git reflog` 能捞回**曾入过库**的悬挂对象，但**从未 staged 的文件在 Git 里没有对象，不可恢复**。 [L2]
→ 这正是「设计文档被 `.gitignore`、放桌面、放聊天工具里」的场景。**影子仓库模式是唯一被验证能解决「找回一个从未进 Git 的文档」的机制。**

### 9.3 编辑器自带能力的真实保留期（决定了我们不能依赖它）

| 机制 | 保留期 | 关键限制 | 等级 |
|---|---|---|---|
| **JetBrains Local History** | 默认**最近 5 个工作日**，`localHistory.daysToKeep` 可调（0=关） | 独立于 VCS，回收站清空后仍可恢复；但**IDE 版本升级会清空** | L2 官方 |
| **Obsidian File Recovery** | 默认**每 5 分钟**快照，保留 **7 天** | 存在 vault 之外、按绝对路径索引 | L2 官方 |
| **Windows File History** | 默认**每小时**复制修改过的文件，保留至空间不足 | 只覆盖库与用户配置文件夹 | L2 官方 |
| **OneDrive 版本历史** | **30 天** | 仅 OneDrive 内 | L2 官方 |
| **VS Code 内建 Local History** | 第三方博客称 `maxFileEntries` 默认 50、`mergeWindow` 10s | **本轮未从官方页核实** → 标 `UNVERIFIED`，依赖前须在设置界面确认 | L4 |

**结论**：编辑器能力**只能当第二层**。5 个工作日 + 升级清空，对「三个月后没人记得为什么这么定」这个痛点完全不够（T2 §7.1 已指出这一点）。

### 9.4 本仓库现状与目标

**现状（L1）**：`document-vault.ts` 已有 `snapshotDocuments` / `restoreDocumentCopy` / `listDocumentSnapshots` / `readProjectMemory` / `rememberPatrol`，按 `projectId` + 规范化项目根**双绑定**隔离；支持 `.md/.txt/.rst/.adoc`；单文件 ≤1MB、单批 ≤100 文件、总量 ≤8MB；拒绝敏感命名、疑似凭据内容与符号链接；每版本记录哈希、体积、父快照与项目身份。

**这已经是一个内容寻址快照库，不是玩具。** 缺的是 §B3 那三件事：原地覆盖、`undo`、`watch`。

**目标形态**（T2 §7.2 的对象模型保持，补齐触发与命令）：
```
.playranger/
  store/objects/<sha256>   # 去重 + 压缩
  refs/<name>              # latest / pre-freeze / manual
  journal.jsonl            # who/what/when/why
  index.json               # 路径 → 当前 hash
```
自动快照触发：每次 `run/check/freeze` 前后、监控目录变更（debounce 5s）、手动。**影子仓库模式**（§9.1）用于覆盖「从未进 Git」的文件。

### 9.5 与 Git 的分工（T2 §7.4 保持，此处只补一句）

**必须讲清，否则被当成重复造轮子**：Git 管源码与提交历史、粒度是 commit、面向协作与合并；PlayRanger Memory 管产物/设计稿/被忽略文件/跨工具操作、粒度是每次运行或每次保存、面向事故回滚与「当时长什么样」、默认不合并只恢复。

### 9.6 诚实边界（必须写进产品页）

- **不能找回第一次快照之前误删的文件。**
- **快照在同盘**：不防硬盘损坏、整机丢失、勒索、保护库自身被删。付费产品还需要外部备份导出、恢复演练、容量策略与加密评估（`PATROL-AND-VAULT.md` §4 已自认）。
- **哈希不是访问控制**（`PATROL-AND-VAULT.md` §5 已自认）。
- 未版本化文件的**雕刻恢复**（PhotoRec/TestDisk/`winfr`）在**带 TRIM 的 SSD 上经常无效**——此说法广泛流传但**本轮未量化核实**，标 `PARTIAL`。

---

## 10. 学习机制：加过期门

> T2 §9 给了三层（规则/基线/偏好）。`AUDIT` 自认缺「历史风险选择、确认/撤销/**过期**工作流」。本节只补过期门与诚实边界。

### 10.1 三层保持，每层加同一条纪律

| 层 | 学到什么 | 新增的过期门 |
|---|---|---|
| 规则学习 | 从失败样本归纳新不变量，**人审后**入库 | 每条规则带 `lastVerifiedBuild`；跨 N 个构建未再命中 → 标 `STALE`，**降级为提示，不再阻断** |
| 基线学习 | 正常轨迹 → 异常检测 | 分布基线随构建漂移，**必须按构建重算**；用旧基线判新构建 → 直接 `BASELINE_MISMATCH` |
| 偏好学习 | 记录人接受/拒绝了哪个修复候选，用于下次**排序** | **不自动提升权限**（T2 已有）；偏好记录带时间与构建，过期即不参与排序 |

**核心纪律**：**陈旧才是学习机制的真实失效模式**，不是「学得不够多」。每条学到的东西必须能被机器判定「还成立吗」。

### 10.2 合法的跨轮学习（有学术根）

- **缓存 bug 签名 + 增长回归语料 + few-shot 样例库** —— 工程上最稳，不涉权重。
- **好奇心驱动探索**：ICM（Pathak et al., ICML 2017）、RND（Burda et al., ICLR 2019）、CTS（Bellemare et al., NeurIPS 2016）；游戏测试侧 **Wuji**（Zhao et al., ASE 2019，网易，进化式深度 RL 用于在线战斗游戏测试）与 **Gordillo et al., IEEE CoG 2021（EA SEED）「Improving Playtesting Coverage via Curiosity Driven RL Agents」**。[L3]

### 10.3 明确不宣称

- **不宣称「AI 自己玩游戏发现设计问题」**（T2 §9/§12 已有）——无法证伪，一旦被问「你怎么证明这是设计问题」就崩，属营销自杀区。
- **不宣称记忆系统已被证明对游戏测试有效。** Mem0（arXiv:2504.19413，LOCOMO 上 LLM-Judge 66.9–68.4% vs 全上下文 72.9%、宣称 ~91% token 节省）**其基准只有约 10 段对话，后续工作批评 LOCOMO 统计效度**；Zep/Graphiti（arXiv:2501.13956）在时序推理上更好。MemGPT/Letta、LangMem、Cognee、A-MEM、HippoRAG 都是真项目，但**没有一个在游戏测试语境下有证据**。→ 跨轮学习收益标 **`UNVERIFIED`**。 [L3/L4]
- **本仓库现状**：`project-memory` 只存巡检状态、异常数量与产物 ID，**不保存整张截图、不猜根因、不把模型建议存成已确认事实**（`PATROL-AND-VAULT.md` §4）。**这是对的，保持。**

---

## 11. 反幻觉协议增补

> T2 §6 已给 L0–L5 分级、四条硬规则、五个输出标签、两个抓手。本节只补三样：VLM 专项、验证层级、以及**用一个真实冲突做示范**。

### 11.1 VLM 专项规则（因为视觉多模态是用户明确要的）

| 事实 | 数字 | 等级 |
|---|---|---|
| 物体存在性探针的 yes 偏置 | POPE 基准（Li et al., EMNLP 2023, arXiv:2305.10355）：LLaVA/mPLUG-Owl 等对「图里有没有 X」**约 99% 回答 yes**，并幻觉出共现物体 | L3 |
| 典型物体幻觉率 | **30–50%** | L3/L4（知识树汇总） |
| 自由描述幻觉率 | LLaVA-1.5-7B 的 **CHAIRs ≈ 0.37**（37% 的描述至少含 1 个幻觉物体） | L3 |
| 相关基准/方法 | HallusionBench、OPERA、AMBER、H-POPE、MMHal-Bench 均真实存在 | L3 |

**由此得出的硬规则**：
1. **VLM 只能产出候选，不能立案。** 任何「这里是方块 / 这里溢出 / 这里缺字」的视觉 claim，必须先被**工具级证据**（占位指纹、契约、结构断言、字形清单、像素统计）corroborate，才能进 `verdict`。
2. **不得用同一模型的多次采样当独立佐证。** POPE 的 yes 偏置证明**模型会自信地同意自己**；SelfCheckGPT（Manakul et al., EMNLP 2023, arXiv:2303.08896，SelfCheck-Prompt 在 wiki_bio 非事实检测上 ~93.4% AUC-PR）靠采样一致性，但**代价是每条 claim N 次额外生成**，且对相关性失效无能为力。→ 佐证必须**异构**：工具输出 / 第二个不同族模型 / 确定性检查。
3. **没有 VLM 就明确 `VISUAL_BLOCKED_NO_VLM`**（T2 已有），**不编造「我看到了」**。本仓库现状正是如此：`capture-visual` 只采集，`visual-review` 无模型时返回未完成——**保持**。

### 11.2 验证层级（从上到下，越上越硬）

```
可执行检查（脚本能判的，绝不让模型判）
  > 确定性工具输出（哈希/状态轨迹/帧时间/构建清单）
  > 异构第二来源（不同族模型 / 官方文档 / 一手材料）
  > 同模型自洽性采样（SelfCheckGPT 类，成本换置信）
```
**自由文本的 bug 报告**用 **CoVe**（Chain-of-Verification，Dhuliawala et al., Meta AI, arXiv:2309.11495）：草稿 → 规划核查问题 → **factored**（独立于草稿作答，避免重复同一个错）→ 修订；其 Factor+Revise 变体表现最好。
**原子事实拆分**可参考 FActScore（Min et al. 2023）与 RARR（Gao et al. 2022）——**本轮未复核其具体数值提升，标 `UNVERIFIED`**。
**不确定性检测**：语义熵（Farquhar et al., *Nature* 630:625–630, 2024，同行评审）。

### 11.3 溯源：PROV-lite（本地可落，不需要基础设施）

**W3C PROV**（PROV-DM / PROV-O，W3C Recommendation 2013）是 entity/activity/agent 溯源的真实标准。本项目取最小子集：每条发现存
`{ source, timestamp, sha256(evidence), verifierThatRan }`。
本仓库已有雏形：`buildHash` / `hashKind`、`result.sha256`、artifact 的失败日志 SHA-256。**升级为强制字段即可。**

### 11.4 活示范：§2.4 的 GameDriver 价格冲突

这就是双源规则该有的样子——两个来源冲突时**并列呈现 + 标 `CONFLICT` + 降低置信度 + 给出动作（重抓官方页并记录时间）**，而**不是择优挑一个写进报价页**。

---

## 12. 优先级：从上到下依次解决

> 排序依据四个乘数：**是否阻塞其他项 × 用户痛感 × 付费证据 × 3 个月内能否做到可信**。难度是工程判断，非实测。

| 序 | 项 | 为什么排这里 | 难度/5 | 交付判据 |
|---|---|---|---|---|
| **1** | **B1 协议通用化** | **总闸**。不修，C8/C9 只能跑在 `chests.length(2)` 的玩具上，一切对外承诺都是空的 | 4 | 新增一款游戏**不需改 protocol 包**；186 项不回退 |
| **2** | **C9 回归爆破半径** | 用户**第一痛**、RESEARCH 排序第 1、Guard/change-guard 已有地基；且是**团队订阅的唯一理由** | 4 | 影响图召回 ≥9/10、TIA 漏选=0 且选择率 ≤40% |
| **3** | **C8 资产接线 + 精确指向** | 用户**第二痛**、RESEARCH 第 5、**真实市场空白**（无工具查「压根没接美术」），是最强差异点 | 4 | 10 个方块事故拦截 ≥9、误报 ≤1；契约违反必 FAIL |
| **4** | **B2 RNG 种子** | 让「复现包带随机种子」从桩变成真；且是 C9 自动二分与 TIA 验证的**前提** | 2 | 同 seed 三连跑字节一致；**改 seed 后重放必须失败** |
| **5** | **B3 误删回滚落地** | 用户明确要；LEARN §2.2 **已设计好**，只差实现；风险低、信任价值高 | 2 | sha256 字节级一致；并发场景拒绝 |
| **6** | **X2 提交前风险报价单** | **最可卖的单一产物**；2+3 做完自然掉出来 | 2 | 一句话含 影响面/预算/必需检查/回滚点 |
| **7** | **X3 VLM 必须工具佐证** | 让「视觉多模态」这个承诺**诚实**；不做就是误报制造机 | 3 | 注入 5 条假视觉结论，全部被拦为 `UNVERIFIED` |
| **8** | **Buddy 桌宠实体化** | Tauri + Rive 配方已明确（§8.2）；X5 的误删提醒是它不可替代的用途 | 3 | 五状态由真实事件驱动；不抢焦点；离线可用 |
| **9** | **学习机制 + 过期门** | 有边界才有信任；过期门是真实失效模式的正面答案 | 3 | `STALE` 规则自动降级；`BASELINE_MISMATCH` 可触发 |
| **10** | **C3/C4 跨端与性能守门** | 团队订阅的第二理由；X6 让成本可控 | 4 | 三端差异可解释率 ≥90%；10 分钟内定位到资源 |
| **11** | **D 套餐：引擎接入服务** | B1 修好后，接入是**唯一能证明不是玩具**的动作（AUDIT 优先后续第 2 条） | 4 | 一个真实 Unity/UE 项目跑通 C8+C9 |
| **12** | **定价重锚 + 付费试点** | 证据已足（§2.1）；但没有真实付费验证前，一切客单价都是假设 | 1 | 5 个目标团队带自己的真实 bug；记录实际工时，不问「省多少」的印象 |

**顺序理由**：1 是地基；2、3 是用户最痛且市场有空白；4、5 是小成本高诚信价值；6、7 是把 2、3 的产出变成**能演示、能卖、且诚实**的东西；8、9 是用户明确要但商业价值次之；10、11 才轮到扩面；12 贯穿但必须在有可演示物之后才谈钱。

---

## 13. 定价重锚与 ROI 算式

### 13.1 为什么必须换锚

T2 §10 的锚是「QA 外包时价 $25–50/hr」。本轮证据显示这个锚**方向对、参照系错**：

- **免费/开源竞品压死工具 SKU**：网易 Airtest·Poco、Unity Test Framework、Unreal Gauntlet **全免费**。
- **付费工具的真实价格**：GameDriver 团队版（**§2.4 冲突项，不得直接引用**）；Backtrace ¥4,080–8,160/席位·年；Sentry $26–80/月。
- **真正的大钱在服务与事故**：Keywords Studios **€780M 营收**（QA+本地化约 40–45%）；腾讯兼容性包 **¥7,000–20,000/次**；Cyberpunk **$10.65M 直接退款**。

→ **结论：按「省下的测试员时数」与「避免的事故」计价，不按「别的测试工具多少钱」计价。** 卖的是**服务预算的替代**与**发布风险保险**，不是开发工具。

### 13.2 三层定价（保持 T2 §10 结构，改锚点说明）

| 层 | 价格 | 对应客户既有科目 | 新锚点 |
|---|---|---|---|
| Indie | $19–39/月 | 个人工具订阅 | 一个 QA 小时 $15–50；**且比不过免费竞品 → 必须靠 C8/B3 这种免费竞品没有的能力立足** |
| Team | $49–99/席位·月 | 内部工具 / 外包 QA 预算 | Backtrace ¥4–8k/席位·年证明席位制在 QA 侧成立；省 1 个测试日/周（$200–400）即回本 |
| Studio | $5k–20k/项目 | 上线前 QA sprint（QAMadness 挂牌 $5k–20k） | 腾讯兼容性包 ¥7k–20k/次是**同类一次性支出**，不需要新立预算 |
| **接入（新）** | $3k–8k 一次性 | 外包/技术服务 | B1 修好后的真实人时 |

### 13.3 给主创看的三行账（用本轮核实过的数字）

1. 一个缺陷平均排查 2 小时 × $15–50/hr = **$30–100/例**；每月 20 例 = **$600–2,000**。
2. 每周手工回归 8 小时 × 2 人 × $15–50 = **$240–800/周 ≈ $1,000–3,500/月**。
3. **flaky 的成本**：Google 口径 ~84% 的绿→红 是噪声 → 团队为噪声付的排查工时，是 C9 第 6 项解法的直接标的。
4. 一次认证/商店重提 = **2 周～1 个月**发布延迟（Juego Studio 案例口径：≈总发行成本 15% 直接返工，**单客户案例，非行业均值**）。

### 13.4 ROI 公式（沿用 RESEARCH §5，不另发明）

```
可验证净收益 = 原流程人工工时成本 − 新流程审阅维护成本 − 推理/设备成本 − 接入摊销
```
**发布事故损失另计，必须有团队自己的历史数据；不编造「避免退款金额」。**

### 13.5 付费试点设计（沿用 T2 §10，加一条）

`2 周 / 1 个项目 / 固定价`，交付物 = ① 项目专属 Preflight 规则 20 条 ② 3 条历史 bug 的复现用例 ③「能省多少小时」的实测报告 ④ **新增：一份该项目的资产真值台账（C8 产物）**。
**用他们自己的 bug 和自己的方块做样例**——这是唯一能证明价值的做法。
**记录上次问题的人工复现/定位/验证/审阅成本，不让他们凭印象回答「省多少」**（RESEARCH §5 已有，保持）。

---

## 14. 明确不做（在 T2 §12 五条之上追加）

6. **不由工具决定美术风格。** 契约由人写；方块可以是合法选择。工具只答「你要的接上了没有」。
7. **不把 VLM 观察单独当结论**（物体幻觉 30–50%）。
8. **不宣称影响图完备**——动态派发盲区必须显式 `UNRESOLVED`。
9. **不把特征化基线当正确性**——它只证明「和以前一样」，且会锁死既有 bug。
10. **不用测试数量当成果指标**——186 项通过 ≠ 会红；变异分才是。
11. **不宣称记忆/学习系统已被证明对游戏测试有效**（Mem0/Zep 等的证据都在对话 QA 基准上，非游戏）。
12. **不把桌宠形态本身写成提效结论**（无对照研究）。
13. **不在材料里引用 §2.4 的冲突价格**，直到重抓官方页。

---

## 15. 本轮口径与未做事项

**本轮实际做了**：
- 读取并核对了 v0.1.0 真实代码状态（协议、RNG、vault、CLI 面、l6 适配器），证据到文件与行。
- 实跑 `npm run typecheck`（通过）与 `npm test`（**29 文件 / 186 项通过**），修正了 `AUDIT-2026-11-10.md` 的过期数字（132 → 186）。
- 四路联网调研：付费意愿与价格、论坛真实诉求、方块化与回归连锁的技术根因、桌宠/本地记忆/反幻觉机制。所有外部数字标 L0–L5。
- 发现并按 T2 §6.2 处理了一处真实来源冲突（GameDriver 价格）。

**本轮没有做（不得当成成果）**：
- **未运行任何真实模型或 VLM**；`preflight` / `evaluate-model` 仍是 `MODEL_NOT_CONFIGURED` 状态。
- **未接入 Unity / Unreal / Godot**；C8 的 T3 引擎接地只核实了官方 API 与插件存在，**未实测**。
- **未实现 B1/B2/B3 与 C8/C9 的任何代码**；本文是规格与判断，不是实现。
- **未做付费验证**；所有客单价均为假设，须按 §13.5 试点核实。
- **未量化核实**：SSD TRIM 下雕刻恢复的失败率、FActScore/RARR 的具体数值提升、VS Code 内建 Local History 的默认值、GitClear 方法学争议的最终结论 —— 均已就地标注。
- 工作树仍 **dirty**（16 改 + 新文档未提交）；本文档亦未提交。

**命名待决**：包名/命令是 `playranger`，但 CLI 帮助、本地保护库目录（`.playraanger-local`）与多份文档标题写作 **`PlayRaanger`**。`TROUBLESHOOTING.md` 已记录过 `playranger` 撞名问题。**建议统一为 PlayRanger**，但这是破坏性改名（影响 bin、目录、文档），须先确认再动。

---

## 16. 来源与口径（本轮新增，可复核）

| # | 来源 | 用途 | 等级 / 口径 |
|---|---|---|---|
| N01 | Slator 榜单 + Keywords Studios 财报转述 | €510M→€780M，QA+本地化占比 | L2 上市公司财报 |
| N02 | CDPR FY2020 业绩报道（NOWRE） | Cyberpunk $10.65M 退款 + ~$38.34M | L2 审计报表派生 |
| N03 | playtestcloud.com/pricing | $1,175 / $3,075 月 | L2 厂商公布价 |
| N04 | wetest.qq.com、cloud.tencent.com 购买指南、15kuaixiu | PerfDog ¥3,000–39,999；云真机 ¥1/min；兼容包 ¥7k–20k | L2 厂商公布价 |
| N05 | aws.amazon.com/device-farm/pricing、firebase.google.com | $0.17/设备·分；$5/物理设备·小时 | L2 官方定价 |
| N06 | unity.cn/product/backtrace、sentry.io/pricing、gameanalytics.com | ¥4,080–8,160/席位·年；$26/$80 月；$299/$499/$99 | L2 厂商公布价 |
| N07 | modl.ai 调查转述（n≈300） | 77% / 70.3% / 94% vs 18% | **L4 由 AI-QA 厂商自办，营销邻近** |
| N08 | Stack Overflow Developer Survey 2025（n≈49,000） | 66% / 45% | L3 大样本一手 |
| N09 | METR RCT 2025 报道 | 慢 19% / 自认快 20% | L3 RCT，n=16，复现偏弱 |
| N10 | Perry et al., ACM CCS 2023（arXiv:2211.03622） | 4/5 任务更不安全且自认更安全 | L3 同行评审 |
| N11 | GitClear 报告转述 | 重复块 +81%、churn 3.3%→7.1% | **L4 方法学有争议（其 CEO 自承）** |
| N12 | Micco 2016 / Listfield 2017（Google flaky） | ~16% / ~1.5% / ~84% | L3 一手发表 |
| N13 | engineering.fb.com 预测式测试选择（2018） | >95% / >99.9% 生产门槛 | L3 一手 |
| N14 | learn.microsoft.com TIA 文档 | 映射/回退全跑/周期刷新 | L2 官方 |
| N15 | computer.org Google TSE 2022 变异测试 | 计算成本 + 无效变异体 | L3 论文 |
| N16 | git-scm.com/docs/git-bisect | 退出码语义、需确定性 | L2 官方 |
| N17 | unity.com/blog《The placeholder asset problem》 | 占位资产扭曲试玩 | L2 官方博文 |
| N18 | learn.unity.com / docs.unity3d.com AssetMetadata | {GUID, localFileID} 与 .meta | L2 官方 |
| N19 | docs.unity.cn shader-error | 洋红 = 默认 error shader | L2 官方 |
| N20 | dev.epicgames.com Data Validation / Remote Control / Python Editor Scripting | Redirector、软引用不 cook、远端 API | L2 官方 |
| N21 | Unity Project Auditor / Odin Validator / unity-meta-check / Lyra ContentValidationCommandlet | 现有校验工具面 | L2 官方/商店 |
| N22 | Unity MCP 官方博文（unity.com/blog） | 官方 agent 接地通道 | L2 官方 |
| N23 | arXiv:2305.10355（POPE）、CHAIR 研究页 | yes 偏置 ~99%；物体幻觉 30–50%；CHAIRs≈0.37 | L3 论文 |
| N24 | arXiv:2303.08896（SelfCheckGPT） | ~93.4% AUC-PR；N 次采样代价 | L3 论文 |
| N25 | arXiv:2309.11495（CoVe, Meta AI） | factored 核查，Factor+Revise 最佳 | L3 论文 |
| N26 | Nature 630:625–630（语义熵, 2024） | 不确定性检测 | L3 同行评审 |
| N27 | w3.org/TR/prov-overview | W3C PROV 溯源标准 | L2 标准 |
| N28 | docs.cline.bot/core-workflows/checkpoints | **影子 Git 仓库模式** | L2 官方 |
| N29 | git-scm.com/docs/git-fsck、git-reflog | **未 staged 文件不可恢复** | L2 官方 |
| N30 | jetbrains.com/help/idea/local-history.html | 5 个工作日、升级清空 | L2 官方 |
| N31 | obsidian.md File Recovery | 5 分钟 / 7 天 | L2 官方 |
| N32 | learn.microsoft.com File History；OneDrive 版本历史 | 每小时 / 30 天 | L2 官方 |
| N33 | plugins.jetbrains.com「IDE Desktop Pet Sprite」 | 构建状态驱动的桌宠先例 | L2 marketplace |
| N34 | rive.app/docs、live2d.com/sdk/license | Rive MIT 免费；Live2D ¥10M JPY 豁免线 | L2 官方 |
| N35 | Electron Window Customization / Tauri config | 透明+置顶+点击穿透及平台坑 | L2 官方 |
| N36 | Matthews et al. DIS 2006；McCrickard et al. INTERACT 2001；CHI 2025 ambient noticeability | glanceable 显示是真 HCI 领域 | L3 论文 |
| N37 | ICM(ICML 2017) / RND(ICLR 2019) / CTS(NeurIPS 2016) / Wuji(ASE 2019) / Gordillo et al.(IEEE CoG 2021, EA SEED) | 好奇心驱动探索的学术根 | L3 论文 |
| N38 | ea.com/seed（Battlefield V） | 601 features ≈ 50 万小时 ≈ ~300 人年 | L3 官方 |
| N39 | Mem0 arXiv:2504.19413、Zep arXiv:2501.13956 及第三方对比 | 记忆系统证据**限于对话 QA 基准** | L3/L4，LOCOMO 效度受批评 |
| N40 | 本仓库实测（`npm test`、`--help`、protocol/vault/l6 源码行） | §1、§3 的全部 L1 事实 | **L0/L1 可复跑** |

> **纪律（沿用 T2 §13）**：所有金额均为**服务商公开报价或上市公司财报**，不得当作「市场成交价」引用；引用必须带年份与口径。
> 真实成交价通常低于挂牌价 20–40%（此折扣区间为 T2 既有判断，**本轮未独立核实**，标 `PARTIAL`）。
> **不把同一篇文章的不同转载当多个独立证据；不用「点赞很多」换算市场规模。**
