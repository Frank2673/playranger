# PlayRanger VLA 游戏试玩/测试智能体 · 技术设计文档

> 版本：v1.0（设计稿，未实现部分均标注「未验证」）
> 对标：米哈游 Gamer VLA（公开信息层级：仅有方向性描述，无公开实现细节；本文所有对标结论为工程推断，非官方对标）
> 适用：厂商内部自动化试玩、流程回归、探索性测试、任务验证
> 硬性边界：**不读游戏内存、不逆向、不注入进程、不使用私有 SDK**；输入仅「屏幕画面 + 自然语言指令」，输出仅「模拟键鼠/手柄」；严禁用于外挂、代肝、破坏游戏公平

---

## 0. 文档定位与阅读顺序

| 读者 | 建议章节 |
|---|---|
| 决策者 | 1 目标、3 差距分析、10 里程碑、11 风险与合规 |
| 架构/开发 | 2 现状基线、4 总体架构、5 模块设计、6 补充核心技术 |
| 算法 | 6.2 感知分层、6.3 Grounding、6.4 动作空间、7 模型方案、6.13 评测口径 |
| 测试/QA | 5.5 评估告警、6.13 评测门禁、10 验收标准 |

本文与仓库内既有文档的关系：`docs/TECH_参赛版技术实现文档.md` 描述当前参赛版的工程实现；`docs/PRODUCT_游戏自动化试玩测试平台_技术实现文档.md` 描述平台产品层。本文是**面向 VLA 智能体能力升级的专项设计**，不复述产品文案，只定义能力边界、接口契约与验收口径。

---

## 1. 设计目标与非目标

### 1.1 一句话目标

让测试人员用一句自然语言描述测试意图，智能体在**只看屏幕**的前提下自主完成导航、对话、解谜、战斗、拾取、分支选择，并在结束时给出**可复核的测试结论与证据链**。

### 1.2 成功判据（可测）

| 编号 | 指标 | 目标值（MVP 阶段） | 长期目标 | 口径 |
|---|---|---|---|---|
| G1 | 任务自主完成率 | ≥ 60%（单游戏、20 条回归用例） | ≥ 85% | 无人工介入完成并通过断言的任务数 / 总任务数 |
| G2 | 平均任务耗时 | ≤ 人工试玩的 1.5 倍 | ≤ 人工 | 从开始执行到断言通过，p50/p95 分别统计 |
| G3 | 循环卡住概率 | ≤ 5% | ≤ 1% | 触发防循环熔断的任务数占比 |
| G4 | 异常识别召回率 | ≥ 70%（预置 30 个已知缺陷） | ≥ 90% | 检出缺陷 / 预置缺陷，按异常分类分别统计 |
| G5 | 端到端决策延迟 | ≤ 800 ms（p95，非战斗场景） | ≤ 400 ms | 截图入队 → 动作下发的时间差 |
| G6 | 证据完整性 | 100% 异常附带截图 + 时间戳 + 动作日志 | 同左 | 报告内可点击复现 |

> 上述目标为**设计目标**，当前仓库未做端到端实测，全部标注「未验证」；实测需按第 6.13 节口径产出基线。

### 1.3 非目标（本轮明确不做）

1. 不做游戏内部状态读取（内存、日志文件、引擎私有 API），也不做任何形式的进程注入。
2. 不做「跳过人工确认的全自动外挂式代肝」，不提供对外商业化代练能力。
3. 不做跨账号/跨区服的大规模压测（与反作弊风险冲突）。
4. 不做模型在线自学习（训练一律离线、有版本、可回滚）。
5. 不做「一个模型零样本通吃所有游戏」的宣传式承诺；跨游戏泛化以**适配包 + 少量示范**为路径。

---

## 2. 现状基线（仓库已有能力，避免重复造轮子）

以下均为 `E:\AI造游戏大赛\playranger` 中**已存在**的模块，本文设计优先在这些模块上演进，不新建平行体系。

| 能力 | 现有落点 | 现状判断 |
|---|---|---|
| 屏幕捕获 / 窗口定位 / 键鼠注入 | [adapters/windows.py](file:///E:/AI造游戏大赛/playranger/playranger/core/engines/adapters/windows.py)（`WindowsAdapter`：`_find_window`、`_capture`、`_click_at`、`_key`、`_type_text`、`_resolve_point`） | 已具备窗口 client 区捕获与坐标换算；动作集有限 |
| 画面指纹 / 重复帧检测 | [native_base.py](file:///E:/AI造游戏大赛/playranger/playranger/core/engines/adapters/native_base.py)（`frame_signature`、`dhash`、`hamming_distance`） | 已有 dHash 基础，可直接用于防循环 |
| 视觉理解 | [vision_engine.py](file:///E:/AI造游戏大赛/playranger/playranger/core/engines/vision_engine.py)（`VisionEngine.inspect/compare/describe`） | 单帧 VLM 打标 + 前后帧对比，无分层感知与 OCR |
| 规划 | [planner.py](file:///E:/AI造游戏大赛/playranger/playranger/core/brain/planner.py)（`Planner.plan/replan/reflect`） | 单步计划 + 重规划 + 反思，**无分层子目标队列** |
| 主循环 | [react_loop.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/react_loop.py)（`ReActLoop.run`，L1 重规划 / L3 策略） | 串行 ReAct，按步循环；无流式与异步并行 |
| 记忆 | [memory.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/memory.py)（`AgentMemory.remember_*` / `recall` / `build_context` / 衰减与合并） | 已有去重合并 + 时间衰减 + 语义召回；无里程碑摘要层级 |
| 动作合法性 | [action_validator.py](file:///E:/AI造游戏大赛/playranger/playranger/core/engines/action_validator.py)（白名单 + 前置条件 + 参数校验） | 已可用作动作安全闸门 |
| 结果校验 | [verifier.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/verifier.py)（`Equals/GreaterThan/SceneChanged/AllOf/AnyOf`） | 有断言 DSL，缺「成功画面特征」这一视觉断言 |
| 缺陷记录 / 分诊 | [recorder.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/recorder.py)、[triage.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/triage.py) | 截图+日志打包、严重度分诊已成型 |
| 报告 | [report.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/report.py)（`build_metrics` / `write_report` HTML） | KPI、趋势、缺陷卡片、时间线已具备 |
| 批量调度 | [orchestrator.py](file:///E:/AI造游戏大赛/playranger/playranger/platform/orchestrator.py)、[batch.py](file:///E:/AI造游戏大赛/playranger/playranger/core/agent/batch.py) | 有并发工作线程池、暂停/停止/重试；**无 VM 级隔离** |
| 任务/事件 API | [console.py](file:///E:/AI造游戏大赛/playranger/playranger/api/console.py)（`POST /tasks`、`POST /tasks/batch`、`GET /stream`、`GET /tasks/{id}/steps|bugs|artifacts`） | SSE 事件流 + 产物服务已有 |
| 持久化 | [db.py](file:///E:/AI造游戏大赛/playranger/playranger/platform/db.py)（`batches`、`tasks`、`steps` 等） | SQLite 单机，已够 MVP；大批量需迁 Postgres |

**结论**：平台骨架（调度、事件、报告、证据）已成型；缺口集中在 **感知分层、VLA 动作头、分层规划、长时记忆、VM 隔离与评测门禁** 五处。本文按这五处展开。

---

## 3. 对标 Gamer VLA 的差距分析

> 说明：米哈游 Gamer VLA 的公开信息只到「视觉-语言-动作统一建模 + 游戏内自主试玩」这一层级，**具体网络结构、动作 token 表、训练数据规模均未公开**。下表为按公开方向做出的工程推断，标「推断」。

| 维度 | Gamer VLA（公开/推断） | PlayRanger 现状 | 差距与补齐策略 |
|---|---|---|---|
| 建模范式 | 单一 VLA 端到端（图像+指令 → 动作 token） | VLM 打标 + LLM 规划 + 规则动作（三段式） | 阶段一保留三段式（可解释、可回归）；阶段二引入动作头小模型做「秒级反射」，VLM/LLM 退化为「低频规划」 |
| 动作输出 | 直接输出离散/连续动作 token（推断） | 结构化 action dict（`GameAction`） | 复用 `GameAction` 作为监督标签 schema，训练时映射为动作 token；推理时保留 dict 以便审计 |
| 时序能力 | 长时序、数小时自主（推断） | 单次任务数百步，上下文靠截断 | 引入「里程碑摘要 + 状态机 + 子目标队列」三层记忆 |
| 泛化 | 多游戏通用底座 + 单游戏微调 | 单游戏适配器 + 白名单动作 | 底座走开源 VLA 候选，单游戏用 50–200 条示范做 LoRA 适配包 |
| 闭环校验 | 内建成功判定（推断） | 断言 DSL（字段级） | 增加「视觉断言」：子目标附带预期画面特征（OCR 文本 + 关键 UI 区域 + 场景分类） |
| 安全边界 | 厂商内测 | 已有边界声明，缺技术强制 | 在驱动层加「禁止读内存/注入」的物理隔离（见 6.11） |

**核心判断**：不追求「一上来就端到端 VLA」。端到端 VLA 在**测试场景**里的可解释性差、失败不可归因，反而降低回归价值。正确路径是 **分层混合**：慢思考（VLM+LLM 规划，1–5 Hz）+ 快反射（动作头，10–30 Hz）+ 硬校验（视觉断言）。

---

## 4. 总体架构与数据流

### 4.1 分层架构

```
┌──────────────────────────────────────────────────────────────────┐
│ L5 交付层  test report / evidence chain / coverage / KPI dashboard │
├──────────────────────────────────────────────────────────────────┤
│ L4 调度层  Orchestrator (worker pool) · VM 隔离 · 用例批次 · 重试    │
├──────────────────────────────────────────────────────────────────┤
│ L3 决策层  分层规划 Planner(L0 任务→L1 子目标→L2 单步) · Replanner  │
│            + 反思 Reflect · 防循环熔断                              │
├──────────────────────────────────────────────────────────────────┤
│ L2 状态层  状态抽象机 · 短期帧窗口 · 里程碑摘要(长期记忆) · 记忆召回  │
├──────────────────────────────────────────────────────────────────┤
│ L1 感知层  捕获 → 预处理 → 分层感知(CV/OCR/VLM) → UI grounding      │
│            → 场景分类 · 异常检测(规则+模型)                          │
├──────────────────────────────────────────────────────────────────┤
│ L0 执行层  Action Validator(白名单/前置条件) → 去抖/限流 → 驱动注入   │
│            (SendInput / 虚拟手柄 / ADB)                            │
└──────────────────────────────────────────────────────────────────┘
        反馈闭环：L0 执行结果 → 新帧 → L1 感知 → L2 状态 → L3 决策
```

### 4.2 单步数据流（一次决策的完整链路）

1. **采集**：抓 client 区帧（PNG bytes），同时记录窗口句柄、client rect、DPI scale、时间戳。
2. **预处理**：缩放到模型输入分辨率（长边 1024，保留原图用于证据），计算 `dhash` 指纹。
3. **分层感知**：
   - 规则层：帧差分 / 黑屏 / 加载条 / 弹窗模板 → 毫秒级；
   - OCR：UI 文本、任务提示、血量数字；
   - VLM：场景分类 + 交互对象 + 可执行动作候选。
4. **状态抽象**：合并到状态向量 `{scene, hp, task_text, options[], entities[], anomaly, loop_score}`。
5. **规划**：若子目标未变 → 走快路径（动作头/规则）；若状态漂移 → L1 重规划；若连续失败 → L2 反思 + L3 策略切换。
6. **动作生成**：输出 `GameAction`（离散键/点击 + 连续鼠标位移/摇杆量）。
7. **校验闸门**：`ActionValidator` 白名单 + 前置条件 + 参数域 + 限流器。
8. **执行**：去抖 → 注入 → 记录动作日志（含命中坐标、耗时、随机抖动）。
9. **校验**：等待 settle（画面稳定）→ 子目标视觉断言 → 记录 step 结果与证据。
10. **记忆写入**：成功/失败/风险分别入记忆，必要时压缩为里程碑。

### 4.3 延迟预算（设计目标，未验证）

| 环节 | 预算 p95 | 说明 |
|---|---|---|
| 捕获 + 预处理 | 25 ms | 复用已有窗口捕获，避免全屏桌面抓取 |
| 规则层感知 | 5 ms | 纯 CV，本地 |
| OCR | 60 ms | 仅 ROI 区域，非全帧 |
| VLM 快路径（小图/低频） | 250 ms | 仅场景切换或每 N 步触发 |
| 规划（LLM） | 400 ms | 仅子目标变更时触发，非每步 |
| 动作头反射 | 30 ms | 端侧小模型/规则 |
| 校验闸门 + 注入 | 20 ms | 本地 |
| **合计（快路径）** | **≈ 150 ms** | 不含 VLM/LLM |
| **合计（慢路径）** | **≈ 800 ms** | 含 VLM + LLM |

**关键设计**：慢路径不阻塞快路径。VLM/LLM 结果进入「计划缓存」，快路径在缓存有效期内持续执行，超时或状态漂移才重新触发慢路径。

---

## 5. 模块详细设计

### 5.1 感知模块

#### 5.1.1 输入与采样策略

- 捕获源：窗口 client 区（优先），桌面截屏为兜底；记录 `dpi_scale` 与窗口偏移。
- 基础频率 3–5 Hz；战斗/快速交互临时升至 10–15 Hz；加载/静止场景降至 1 Hz（省算力）。
- 采样自适应规则（状态驱动）：
  - `scene == loading` → 1 Hz + 超时计时；
  - `scene == combat` → 12 Hz；
  - `loop_score > 阈值` → 升频观察，避免漏掉瞬态异常。

#### 5.1.2 分层感知（三层递进，避免全帧大模型）

| 层 | 方法 | 输出 | 时延 | 触发条件 |
|---|---|---|---|---|
| P0 规则 | 帧差分、黑屏检测、加载模板、弹窗模板、血迹/死亡色块 | `anomaly` 粗判 + `scene` 粗判 | ms | 每帧 |
| P1 OCR | 轻量 OCR（ROI：任务栏/对话框/血条/选项） | `task_text`、`hp_text`、`options` | ~60 ms | 场景变化或文本区域变化 |
| P2 VLM | 多模态模型（`VLMClient.inspect_json`） | 场景分类、实体列表、候选动作、文本摘要 | 200–400 ms | 场景切换 / 每 N 步 / P0 异常 |

输出统一为 `PerceptionFrame`（见附录 A.1）。

#### 5.1.3 场景分类与交互对象识别

- 场景类别（固定枚举，便于统计覆盖率）：`dialogue / combat / loading / puzzle / menu / map / cutscene / error / unknown`。
- 交互对象：NPC、宝箱、可交互点、障碍、敌人、拾取物、传送点。
- UI 解析：任务提示、血量/蓝量、CD、倒计时、弹窗、选项列表、按钮态（可点/灰）。
- 异常画面：黑屏、白屏、卡死（连续 N 帧 dHash 距离≈0 且无进度）、报错弹窗、贴图异常（大面积纯色/紫块）、交互失效（点击后无任何状态变化）。

#### 5.1.4 OCR 作为感知补充的约束

- OCR 只读**画面可见文本**，不读日志/内存，符合硬性边界。
- OCR 结果用于：断言（任务文本比对）、选项匹配、数值解析（血量/CD）；不用于驱动「绕过 UI」的操作。
- 语言支持优先级：简体中文 → 英文 → 日文（待确认字体包与模型）。

### 5.2 记忆与状态管理模块

#### 5.2.1 三层记忆

| 层 | 内容 | 容量/窗口 | 落点 |
|---|---|---|---|
| M0 短期帧窗 | 最近 K 帧图像指针 + 动作序列 + 当前子目标 | K=8–16 | 内存环形缓冲 |
| M1 情节记忆 | 每个 step 的状态摘要、动作、结果、断言 | 单任务全量（结构化） | `steps` 表 / JSON |
| M2 里程碑摘要 | 已完成目标、关键转折、失败尝试、风险记录 | 压缩后 ≤ 15 条/任务 | 复用 `AgentMemory`，新增 `milestone` 类型 |

#### 5.2.2 上下文压缩策略

- 触发：短期窗口将溢出 或 每完成一个子目标 或 每 N=20 步。
- 方法：把连续 step 压缩成「事件三元组」：`(状态特征, 动作意图, 结果)`；丢弃重复帧与无信息动作。
- 保护：**失败尝试与异常必须保留原文**（不可摘要），供复盘；成功路径可摘要。
- 与现有 `AgentMemory` 对齐：`remember_success/failure/bug` 已有合并去重与时间衰减，本设计只新增 `milestone` 与「按子目标索引」的召回键。

#### 5.2.3 状态抽象机

状态枚举与迁移（简化）：

```
BOOT → NAVIGATING ⇄ INTERACTING ⇄ COMBAT ⇄ PUZZLE
                   ↓
                LOADING(wait) → 超时 → ANOMALY
                   ↓
             STUCK(retry xN) → 熔断 → ABORT
```

- 每个状态携带：进入时间、已用步数、重试计数、最后成功动作。
- 迁移条件由感知层 `scene` + 断言结果 + 计时器共同决定。
- 状态机是**规划层的输入**，不是替代品：规划仍可跨状态生成子目标。

#### 5.2.4 防循环策略（三信号融合）

1. **画面重复**：`dhash` 汉明距离 ≤ 2 连续 N 帧（复用 `native_base.dhash`）。
2. **动作指纹**：`hash(action_type, params 归一化)` 连续重复 M 次。
3. **状态停滞**：`scene + task_text + hp` 三元组连续不变超过 T 秒。

融合判定 `loop_score = w1*frame + w2*action + w3*state`：
- `loop_score ≥ 0.6` → 重试（换动作/换目标）；
- `loop_score ≥ 0.85` 连续 2 次 → 上报异常 + 截图；
- `loop_score ≥ 0.95` 连续 3 次 → 熔断终止（`ABORT`），报告标记「疑似卡死」。
- 所有阈值可配（任务级 override），默认值写入配置中心并随报告记录。

#### 5.2.5 导出

- 记忆可结构化导出为 `memory_dump.jsonl`（每行一条：type、subgoal_id、summary、evidence_ref、ts），随任务产物落盘，用于复盘与训练数据筛选。

### 5.3 规划推理模块

#### 5.3.1 分层规划（L0/L1/L2）

| 层 | 频率 | 输入 | 输出 | 实现落点 |
|---|---|---|---|---|
| L0 任务分解 | 每任务 1 次（可重入） | 自然语言任务 | 子目标 DAG（有序/可并行） | `Planner.plan` 扩展为多子目标 |
| L1 子目标细化 | 每子目标 1 次 | 子目标 + 当前状态 | 步骤序列 + **预期成功画面特征** | `Planner.plan` |
| L2 单步决策 | 每步 | 状态 + 步骤上下文 | 单个 `GameAction` | `Planner.plan`（现有能力） |
| 重规划 | 触发式 | 失败/漂移/异常 | 新子目标或新步骤 | `Planner.replan`（现有 L1 重规划） |
| 反思 | 连续失败触发 | 失败轨迹 | 因果假设 + 策略切换 | `Planner.reflect`（现有） |

#### 5.3.2 子目标契约（新增，关键）

每个子目标必须显式给出「可判定」的成功特征，否则不允许进入执行队列：

```json
{
  "subgoal_id": "sg-003",
  "intent": "与守卫对话并选择『出示通行证』分支",
  "precondition": {"scene": "dialogue", "task_text_contains": "守卫"},
  "expected_visual": {
    "scene": "dialogue",
    "ocr_must_contain": ["通行证", "放行"],
    "ui_region_change": {"region": "dialog_box", "min_change_ratio": 0.15},
    "forbidden": ["error_popup", "black_screen"]
  },
  "timeout_s": 60,
  "max_attempts": 3,
  "on_fail": "replan"
}
```

> 设计原则：**没有成功特征的子目标等于没有验收标准**，即使执行成功也无法判定，测试价值为零。

#### 5.3.3 动态重规划与因果推理

- 触发源：断言失败、场景非预期、异常检测命中、`loop_score` 超阈、超时。
- 因果推理模板（LLM prompt 结构化约束）：
  - 「缺前置」：交互提示「需要 X」→ 规划去获取 X；
  - 「位置错」：目标不可见 → 规划导航/转向；
  - 「时序错」：CD 未好/加载中 → 插入等待子目标；
  - 「UI 遮挡」：弹窗遮挡 → 规划关闭弹窗；
  - 「不可达」：多次尝试失败 → 判定环境限制，上报而非死磕。
- 重规划必须引用「失败证据」（截图 + 最近动作），禁止凭空猜测。

#### 5.3.4 与 ReActLoop 的关系

- `ReActLoop.run` 保留为主循环骨架，改造点：
  1. 循环入口接收「子目标队列」而非单一 goal；
  2. `_plan_step` 输入增加 `current_subgoal` 与 `expected_visual`；
  3. `_observe_state` 输出增加 `PerceptionFrame` 字段（scene/ocr/anomaly/loop_score）；
  4. 新增 `_verify_subgoal`（调用视觉断言）；
  5. `_replan_l1` 升级为「子目标级重规划」，并写里程碑。

### 5.4 动作生成与执行驱动模块

#### 5.4.1 动作空间（统一 schema）

离散动作（枚举，受白名单约束）：

| 类别 | 动作 | 参数 |
|---|---|---|
| 移动 | `walk_forward/back/left/right`、`sprint`、`jump`、`dodge` | duration_ms |
| 视角 | `look_delta` | dx, dy（归一化 -1..1） |
| 交互 | `interact`、`talk`、`pickup`、`open_chest` | target（实体 id 或坐标） |
| 战斗 | `attack`、`skill(n)`、`use_item(n)`、`switch_target` | target, n |
| UI | `click(x,y)`、`choose_option(k)`、`close_popup`、`open_menu` | 归一化坐标 |
| 系统 | `wait(ms)`、`screenshot`、`abort` | ms |

连续动作：`move_delta(dx,dy)`、`look_delta(dx,dy)`、`stick(lx,ly,rx,ry)` —— 归一化到 `[-1,1]`，驱动层换算为像素/虚拟手柄轴值。

**坐标规范**：一律使用**归一化 client 区坐标** `(0..1, 0..1)`，由适配器按 `dpi_scale + client rect` 反算物理像素。这解决了多分辨率与 DPI 缩放的核心痛点（见 6.3）。

#### 5.4.2 输出范式：直接动作 vs 脚本

- 端到端路径（阶段二）：模型直接输出动作（token 化），执行层零解析。
- 混合路径（阶段一，当前）：LLM 输出结构化 `GameAction`，由 `ActionValidator` 校验后执行。**解析成本被压到只做 schema 校验，不做语义二次推断**。
- 两者共用同一 `GameAction` schema 与执行器，便于 A/B 对比（见 8.4 消融）。

#### 5.4.3 执行层设计

- `WindowsAdapter` 扩展：`SendInput` 相对移动、按键按下/抬起分离；插值步长与时间戳固定并可审计。
- 虚拟手柄：ViGEmBus（待确认许可与稳定性）；主机游戏优先 Xbox 协议。
- 防误触与工具自保护：
  - 同一动作 300 ms 内重复时去抖；
  - 单目标动作速率上限（默认 8 次/秒，突发不超过 12），超限返回明确错误；
  - 长按/连发超过 30 s 时中止并记录。
- **边界**：仅对书面授权的目标使用 OS 合成输入；不做进程/DLL/内存注入。限流用于防误触与防止工具过载，不用于规避风控，也不构成授权。

#### 5.4.4 实时性

- 流式推理：动作头按帧增量输出，配合「动作预取队列」（预生成下一步候选，校验通过才放行）。
- 失败即降级：动作头超时 → 回退规则动作（模板/上一次成功动作）；两次降级 → 升级慢路径规划。

### 5.5 评估、告警与测试报告模块

#### 5.5.1 子目标校验（视觉断言，新增）

在现有 `verifier.py` 的字段级断言之外，新增 `VisualAssertion`：

| 断言 | 判定 | 依赖 |
|---|---|---|
| `OCRContains(texts)` | 指定 ROI 内 OCR 命中全部/任一关键词 | OCR |
| `SceneIs(scene)` | VLM/规则场景分类匹配 | 感知 |
| `RegionChanged(region, ratio)` | 指定 UI 区域帧差比例 ≥ 阈值 | 帧差 |
| `EntityAppeared(name)` | 目标实体出现（VLM 列表） | VLM |
| `NoAnomaly(types)` | 无指定异常 | 异常检测 |
| `WaitUntil(assertion, timeout)` | 轮询直到成立/超时 | 组合 |

组合方式复用 `AllOf/AnyOf`。断言结果统一 `VerificationResult`，写入 step。

#### 5.5.2 异常分类学（固定 taxonomy，便于统计与回归）

| 类别 | 子类 | 检出方式 | 默认严重度 |
|---|---|---|---|
| 加载类 | 加载超时、无限加载、白屏/黑屏 | 计时 + 画面规则 | P1 |
| 流程类 | 任务无法推进、子目标超时、卡死 | 断言 + loop_score | P1 |
| 交互类 | 点击无效、按钮灰、选项无法选择 | 动作后状态无变化 | P1 |
| 战斗类 | 角色死亡、卡战斗、数值异常（HP 不减/暴增） | OCR + 规则 | P2 |
| 分支类 | 分支不可达、分支互斥错误、存档点丢失 | 多次重规划失败 | P2 |
| UI/资源类 | 弹窗报错、贴图缺失（紫块）、文本乱码 | 模板 + VLM | P2 |
| 性能类 | 帧率骤降、卡顿、CD 显示异常 | 采样间隔/规则 | P3 |
| 环境类 | 窗口失焦、分辨率变化、输入法遮挡 | 适配器自检 | P3 |

每条异常必须携带：`type/subtype、severity、first_seen_step、screenshot_ref、action_log_ref、state_snapshot、repro_hint`。

#### 5.5.3 异常策略（可配置）

- `retry(n)`：原动作重试 n 次（默认 2）；
- `replan`：触发一次 L1 重规划（默认）；
- `skip_branch`：跳过当前分支，记录「未覆盖」；
- `abort_task`：终止任务并告警；
- `pause_and_notify`：暂停并等待人工（多用于开发期）。
- 策略按「异常类别 × 游戏 × 用例」三级覆盖，配置随任务快照存档，保证可复现。

#### 5.5.4 测试物料产出（扩展现有 `report.py`）

| 物料 | 内容 | 落点 |
|---|---|---|
| 任务结果 | 通过/失败/中止 + 结论原因 | `tasks` 表 |
| 总耗时与分段耗时 | 感知/规划/执行/等待各占比 | step 聚合 |
| 自主完成率 | 断言通过子目标 / 总子目标 | 报告 KPI |
| 动作日志 | 时间戳、动作、参数、坐标、耗时、抖动 | `steps` |
| 异常证据 | 截图（异常帧 + 前 2 帧）、状态快照 | bug 目录 |
| 分支覆盖 | 子目标 DAG 覆盖热力（达成/跳过/失败） | 报告新章节 |
| 复现提示 | 起始状态 + 关键动作序列 + 配置快照 | bug 卡片 |

#### 5.5.5 告警

- 事件：P0/P1 异常、卡死熔断、批量通过率跌破阈值。
- 通道：控制台 SSE（已有 `GET /stream`）+ 可选 Webhook。
- 去重：同一 `bug signature` 在窗口期内合并计数，不重复刷屏。

### 5.6 调度与隔离模块

- 复用 `Orchestrator`（已有 worker pool、暂停/恢复/扩缩容、取消令牌）。
- 新增隔离层：
  1. **进程隔离**：每个 worker 独立会话/桌面（Windows Session 或最小化独立用户）；
  2. **VM 隔离**：批量回归走 Hyper-V/VMware 快照，一台 VM 一个用例，测试后回滚快照；
  3. **网络隔离**：测试环境禁止访问生产服，DNS 层白名单；
  4. **数据隔离**：截图/日志按任务密钥加密或至少按租户目录隔离，未上线内容不外传。
- 调度策略：按「游戏 × 用例 × 环境」三维排队；同游戏同环境串行（避免抢焦点），不同环境并行。
- 资源预算：CPU/内存/显存按 worker 配额，超出即排队（防止 VLM 并发把端侧打爆）。

---

## 6. 补充核心技术（本设计的重点增量）

> 以下 12 项是需求文档未显式展开、但决定成败的关键技术。每项给出「问题 → 方案 → 关键参数 → 验证方式」。

### 6.1 窗口捕获与多分辨率适配

- **问题**：全屏截屏含任务栏/遮挡；不同 DPI、窗口缩放导致模型输出坐标失真。
- **方案**：
  1. 用 `GetClientRect + ClientToScreen` 取 client 区，`BitBlt/PrintWindow` 捕获（现有 `windows.py` 已具备）；
  2. 记录 `dpi_scale = 物理像素 / 逻辑像素`，捕获后统一缩放到模型输入长边 1024；
  3. 所有坐标在**归一化空间**流转，仅在最底层注入前做一次反算；
  4. 分辨率/窗口尺寸变化 → 触发 `ENV_CHANGED` 事件，作废当前计划缓存并重新校准。
- **关键参数**：模型输入长边 1024/1280；缩略图 320 用于指纹与快筛。
- **验证**：在 1280×720 / 1920×1080 / 2560×1440 / 4K + DPI 125%/150% 共 8 组下，点击同一 UI 按钮，命中偏差 ≤ 3 px。

### 6.2 感知分层与「三速感知」

- **问题**：每帧都跑 VLM 不现实（成本 + 延迟）。
- **方案**：P0 规则（每帧）→ P1 OCR（ROI，变化触发）→ P2 VLM（场景切换/低频）。三速结果带 `confidence`，低置信时自动升一级。
- **关键参数**：P2 最小间隔 500 ms；`confidence < 0.6` 强制升 P2。
- **验证**：在固定录像集上对比「全 VLM」与「分层」，延迟下降 ≥ 60%，场景分类准确率下降 ≤ 3%。

### 6.3 UI 元素 Grounding 与坐标映射

- **问题**：模型说「点击开始按钮」，但按钮在哪？纯文本坐标输出不稳定。
- **方案**：
  1. **候选框生成**：CV 找按钮/文本块候选（颜色/边缘/模板），OCR 给候选框文本；
  2. **语义匹配**：把「点击 X」与候选框文本做匹配（精确 → 模糊 → 同义），输出 top-k 候选；
  3. **VLM 兜底**：候选不足时让 VLM 输出归一化 bbox；
  4. **坐标校验**：点击前用「悬停高亮差异」验证命中（可选，战斗场景关闭）。
- **关键参数**：top-k=3；匹配阈值 0.75；bbox 归一化误差容忍 2%。
- **验证**：标注 200 个 UI 目标，命中率 ≥ 90%，错误点击 ≤ 2%。

### 6.4 动作空间离散化与 Token 化（为 VLA 训练做准备）

- **问题**：连续坐标/时长无法直接做分类建模；端到端需要动作 token。
- **方案**：
  - 离散化：坐标按 32×18 网格（或 64×36）离散；时长按 {50,150,500,1500} ms 桶；摇杆按 9 档（-1,-0.75,…,1）；
  - 动作 token 表：`<ACT_TYPE>` + `<PARAM_1>` + …，总词表 ≤ 512；
  - 训练标签直接由 `GameAction` 归一化生成，**推理仍可还原为 `GameAction`**，保证审计。
- **关键参数**：网格 64×36；词表 512；动作序列最大长度 16。
- **验证**：离散化-还原往返误差 ≤ 1 格（坐标）/ ≤ 1 档（摇杆）。

### 6.5 确定性动作去抖与限流

- **问题**：模型抖动可能造成误点、连点、瞬移，或让测试工具自身过载。
- **方案**：
  1. **语义去抖**：同一意图在 300 ms 内重复 → 合并；
  2. **确定性轨迹**：按固定步长与时间戳插值，不使用随机抖动或“人类速度曲线”；
  3. **速率限流**：令牌桶（容量 12，速率 8/s），超限明确拒绝并记录，不悄悄丢弃。
- **关键参数**：见 5.4.3；所有参数随任务快照存档。
- **验证状态**：误操作率下降 ≥ 70%、任务完成率下降不超过 5% 是设计门禁，尚未进行真实目标验证。限流不能替代目标授权。

### 6.6 端到端延迟与流式推理

- **问题**：慢路径（VLM+LLM）秒级，游戏节奏等不起。
- **方案**：
  1. **计划缓存**：子目标级缓存，状态未漂移即复用；
  2. **预取**：动作头输出下一步候选，校验通过即入队；
  3. **异步管线**：捕获线程 / 感知线程 / 决策线程 / 执行线程用有界队列解耦，队列满即丢弃最旧帧（保最新）；
  4. **超时降级**：VLM 300 ms 未回 → 用规则结果继续。
- **关键参数**：队列深度 4；VLM 超时 300 ms；LLM 超时 800 ms。
- **验证**：p95 延迟按 4.3 表逐项打点（需埋点：capture_ts/decision_ts/execute_ts）。

### 6.7 长时记忆与上下文压缩（数小时连续试玩）

- **问题**：上下文窗口有限，数小时轨迹无法全量入 prompt。
- **方案**：
  1. **里程碑摘要**：每完成子目标写一条（≤ 80 字），带 `evidence_ref`；
  2. **符号化状态**：把「已解锁区域/已获得道具/已完成任务」维护为结构化集合，直接进 prompt（比自然语言省 10 倍 token）；
  3. **召回**：按「当前场景 + 子目标意图」检索 top-3 相关历史（复用 `AgentMemory.recall`）；
  4. **遗忘**：低价值成功路径按时间衰减（复用 `decay_factor`），失败/异常永不衰减。
- **关键参数**：prompt 中记忆 ≤ 1200 token；里程碑 ≤ 15 条；召回 top-3。
- **验证**：4 小时连续测试中，上下文 token 稳定在预算内，里程碑召回正确率 ≥ 80%（人工抽检 50 条）。

### 6.8 防循环与「卡死」判定的工程化

- 已在 5.2.4 给出三信号融合。补充两个工程细节：
  1. **合法等待 vs 卡死**：加载/过场/CD 属于合法静止，靠 `scene + 计时器白名单` 排除；
  2. **重试策略**：重试不是重复同一动作（那是死循环），而是按「动作族轮换」：原动作 → 反向 → 换目标 → 换交互方式 → 重规划。
- **验证**：注入 10 个卡死场景（假加载、无响应按钮、循环传送），熔断命中率 10/10，误熔断（合法加载）≤ 1。

### 6.9 子目标成功画面特征（把「我觉得成功了」变成「可判定」）

- 已在 5.3.2 给出 schema。补充生成方式：
  1. 首次由 LLM 依据任务语义**预生成**；
  2. 执行失败后由反思**修正特征**（例如原以为出现「任务完成」提示，实际是「获得道具」）；
  3. 特征库按游戏沉淀，复用率随回归次数上升（这就是数据飞轮的一部分）。
- **验证**：同一子目标连续 3 次执行，断言一致率 ≥ 95%（排除随机事件）。

### 6.10 证据链与可复现性

- 每个 step 落盘：`{ts, frame_ref, perception, action, validator_result, settle_ts, assertion, memory_write}`。
- 异常链：`首现帧 + 前 2 帧 + 后 2 帧 + 动作序列 + 配置快照 + 窗口参数`。
- **可复现三要素**：起始快照（存档/场景）、动作序列（含随机种子）、配置快照。
- **验证**：随机抽 20 个缺陷，按证据链人工复现，成功率 ≥ 80%。

### 6.11 安全边界与实现状态

| 边界 | 技术强制手段 |
|---|---|
| 不读内存 | 驱动层仅依赖 `user32/gdi32` 公开 API；代码评审 + CI 检查禁用 `OpenProcess/ReadProcessMemory` 等符号 |
| 不注入进程 | 不加载 DLL 到目标进程；不使用 `CreateRemoteThread`；CI grep 黑名单 |
| 不用私有 SDK | 依赖清单白名单；新增依赖需评审 |
| 测试/正式环境分离 | 设计目标：统一授权对象与精确目标校验；当前各执行入口尚未全部落实 |
| 素材保密 | 产物目录按任务隔离 + 可选加密；导出走审批；报告不含未上线剧情原文（可配置脱敏 OCR 词表） |
| 防止工具过载 | 确定性动作去抖、速率上限、超限拒绝并审计；不宣称规避风控 |

> 表中“设计目标”与已有代码能力必须分开验收；未落实项一律标「未满足」，不得描述为已经强制生效。

### 6.12 数据飞轮与标注流水线

- 采集：任务产物（帧序列 + 动作 + 结果）→ 自动筛「高价值样本」（失败、异常、分支转折、人工修正）。
- 标注：只标注**动作意图 + 结果**（弱监督），不要求逐帧框标注，降低标注成本。
- 数据格式：`(instruction, frame_t, history_k, action_t, result_t)`，直接可转训练样本。
- 版本：数据集版本化（hash + 日期 + 游戏版本），训练/评测用同一版本切分，防泄漏。
- **验证**：每轮迭代至少新增 500 条有效样本，训练集/评测集按「游戏版本 + 场景」分层切分。

### 6.13 评测口径与门禁

| 指标 | 口径 | 门禁（阶段二） |
|---|---|---|
| 自主完成率 | 断言通过任务 / 总任务 | ≥ 60% 才允许发布适配包 |
| 异常召回 | 检出 / 预置缺陷 | ≥ 70% |
| 误报率 | 误报异常 / 总报异常 | ≤ 20% |
| 延迟 | p50/p95 端到端 | p95 ≤ 800 ms |
| 每任务成本 | token + 调用次数 | ≤ 预算上限（待定） |
| 回归稳定性 | 同用例 5 次通过率方差 | 标准差 ≤ 0.1 |

- 门禁实现：`scripts/eval_gate.py`（待建，未实现），输出 JSON 供 CI 判定；不达标直接阻断合并。

#### 6.13.1 Grounding 与游戏任务评测必须分列

ScreenSpot-Pro 是**单步 GUI grounding**基准：输入截图与自然语言指令，预测目标点或框，以预测点落入 ground-truth bounding box 的准确率评分。它不评估多步导航、游戏通关、缺陷发现或 PlayRanger 的端到端效果。官方定义见 [ScreenSpot-Pro 论文](https://arxiv.org/abs/2504.07981) 与 [项目仓库](https://github.com/lxxxxrl/ScreenSpot-Pro)。

- `grounding accuracy`：单步目标定位准确率，不可替代 `task success rate`。
- `task success rate`：在给定游戏版本、种子、初始状态、动作预算与人工授权下完成任务的比率。
- `defect recall / false positive`：对预置或人工确认缺陷的检出与误报，需独立 oracle，不能由 grounding 分数推导。
- 引用外部分数时必须标注模型精确版本、benchmark split、prompt/parser、推理设置、来源与检索日期；公开模型分数统一标「外部结果」，不得写成 PlayRanger 实测。
- 当前仓库未运行 ScreenSpot-Pro；上述三类 PlayRanger 端到端指标均未形成完整基线。

---

## 7. 模型方案

### 7.1 总体选型策略

**不承诺自研基础 VLA**。分三层：

| 层 | 选型 | 角色 | 状态 |
|---|---|---|---|
| 慢思考（规划） | 现有 LLM（`LLM_MODEL`，如 qwen-max） | 任务分解、重规划、反思 | 已接入 |
| 中速感知 | VLM（`VLM_MODEL`，如 qwen-vl-max） | 场景/实体/异常理解 | 已接入 |
| 快反射（动作） | 开源 VLA 底座 + 单游戏 LoRA 适配 | 秒级动作输出 | **待选型（未验证）** |

候选（均为公开开源，需自行核验许可与显存）：

- **OpenVLA** 系列：离散动作 token，适配机器人；移植游戏需重定义动作表；
- **π0 / openpi**：流式动作头（flow matching），适合连续控制；
- **RDT-1B**：双臂机器人，动作维度偏高，需裁剪；
- **NVIDIA GR00T N1**：人形机器人通用底座，动作空间需重映射；
- **社区游戏 VLA 复现**：公开度低，谨慎采用。

> 说明：以上均为机器人领域 VLA，**没有公开的「游戏 VLA」可直接复用**；迁移成本主要在「动作空间重定义 + 输入分辨率 + 时序频率」。具体选型需在阶段二用 8.4 消融实验决定，本文不预设结论。

### 7.2 输入输出规格（建议）

- 输入：`(frame_t 1024×576 RGB, frame_{t-1}, instruction tokens, history tokens ≤ 1200)`；
- 输出：动作 token 序列（≤ 16 token），解码为 `GameAction`；
- 频率：推理 10–30 Hz（端侧）；训练帧率 5 Hz 采样，动作标签对齐最近帧。

### 7.3 训练数据格式

```json
{
  "episode_id": "ep-20261129-0001",
  "game": "demo-game@v1.2.3",
  "instruction": "前往村口找到守卫并出示通行证",
  "frames": [{"t": 0, "ref": "frames/0000.png"}],
  "steps": [
    {"t": 0, "history": ["<init>"], "action": {"type": "walk_forward", "params": {"duration_ms": 800}}, "result": "ok"}
  ],
  "labels": {"subgoal_id": "sg-003", "success": true, "anomaly": null},
  "split": "train"
}
```

- 负样本：失败动作 + 失败原因（缺前置/无效点击/卡死）必须保留，占比 ≥ 20%。
- 奖励标注：`success(+1) / neutral(0) / harm(-1 仅限违规操作)`；**不引入游戏内数值奖励**（避免与公平性冲突）。

### 7.4 微调路径（单游戏适配包）

1. 基线：零样本 VLA 直接跑 20 条用例，记录完成率；
2. 采集 50–200 条人工示范（含关键分支）；
3. LoRA 微调（动作头 + 视觉编码器 adapter），冻结主干；
4. 评测集单独留出（同游戏不同时间段版本）；
5. 产出「适配包」（权重 + 动作映射 + 成功特征库 + 配置），版本化可回滚。

### 7.5 训练/推理成本控制

- 端侧推理优先半精度/FP8；显存不足时降分辨率（1280→1024→768）并重跑评测；
- 批量训练离线跑，单次迭代成本记录（GPU 小时 + 数据标注人时）；
- 所有成本口径写入实验记录，禁止「只报 token 单价」。

---

## 8. 与现有平台的集成映射

| 设计能力 | 现有落点 | 改造方式 |
|---|---|---|
| 感知 `PerceptionFrame` | `VisionEngine` | 新增 `perceive(frame)` 编排层（规则+OCR+VLM），保留 `inspect/compare` 兼容 |
| 分层规划 | `Planner` | `plan()` 扩展 `subgoals[]`；新增 `plan_subgoal()`；`replan()` 支持子目标级 |
| 主循环 | `ReActLoop` | 增加子目标队列、视觉断言、里程碑写入（见 5.3.4） |
| 记忆 | `AgentMemory` | 新增 `milestone` 类型与 `subgoal` 索引；导出 `memory_dump.jsonl` |
| 动作 | `ActionValidator` + `WindowsAdapter` | 动作表扩展（见 5.4.1）；适配器加限流/平滑/DPI 换算 |
| 断言 | `verifier.py` | 新增 `VisualAssertion` 族，与现有 DSL 组合 |
| 异常 | `triage.py` + `recorder.py` |  taxonomy 对齐（见 5.5.2）；严重度映射沿用 |
| 报告 | `report.py` | 新增「分支覆盖」「分段耗时」「子目标达成率」章节 |
| 调度 | `Orchestrator` / `batch.py` | 增加环境维度与 VM 隔离适配器 |
| 事件 | `console.py GET /stream` | 新增事件类型：`subgoal_start/verify`、`anomaly`、`loop_break`、`env_changed` |
| 持久化 | `db.py` | 新增 `subgoals`、`anomalies`、`milestones` 表（迁移脚本待写） |

> 说明：以上接口中，`GET /tasks/{id}/steps|bugs|artifacts`、`POST /tasks`、`POST /tasks/batch`、`GET /stream` 均为仓库中**已存在**的路由（见 `console.py`），本文只做事件类型与字段扩展，不新增平行 API。

---

## 9. 里程碑与验收标准（MVP1–4）

| 阶段 | 能力 | 交付物 | 验收标准 |
|---|---|---|---|
| **MVP1** | 固定场景识别 + 回放式执行 + 明显卡死检测 | 场景分类器、回放执行器、黑屏/卡死规则、截图证据 | 3 个固定场景识别准确率 ≥ 90%；回放 5 条脚本成功率 ≥ 95%；明显卡死检出 5/5 |
| **MVP2** | 分层规划 + 短期记忆 + 简单战斗/对话 + 自动重试 | 子目标 DAG、`VisualAssertion`、短期帧窗、重规划 | 10 条用例自主完成率 ≥ 50%；重试后恢复率 ≥ 40%；误熔断 ≤ 2 |
| **MVP3** | 长时摘要记忆 + 流式推理 + 完整报告 | 里程碑摘要、状态机、证据链、报告扩展 | 连续试玩 2 小时不崩；上下文 token 稳定；报告 100% 异常带证据 |
| **MVP4** | 多游戏泛化 + 批量调度 + 可视化监控 | 适配包机制、VM 隔离、监控面板 | 3 款游戏各 20 条用例完成率 ≥ 60%；批量 50 用例并发稳定；门禁全绿 |

> 每阶段验收必须包含「反向测试」：注入一处缺陷，门禁必须 FAIL；合法输入必须 PASS。

---

## 10. 风险与合规边界

| 风险 | 影响 | 缓解 |
|---|---|---|
| 未授权自动化 | 法律/合作关系风险 | 默认拒绝；仅自有、厂商书面授权或仓库 fixture；精确目标 allowlist 与审计记录 |
| 账号或反作弊误伤 | 测试账号被封 | 使用厂商提供的测试账号与书面测试范围；不做反作弊绕过；限速不构成授权 |
| 未上线内容泄露 | 保密违约 | 产物加密/隔离；OCR 脱敏词表；导出审批 |
| 模型幻觉导致误报 | 报告可信度下降 | 断言必须证据化（截图+OCR）；低置信标「疑似」；人工复核抽检 |
| 端侧算力不足 | 延迟超标 | 分层感知 + 降分辨率 + 规则兜底；预算内降级 |
| 跨游戏泛化失败 | 商业化受限 | 适配包 + 示范微调；不承诺零样本通用 |
| 长时运行漂移 | 数小时后失效 | 里程碑记忆 + 定期自检（场景/UI 校准）+ 心跳告警 |

---

## 11. 待决策项（需用户/团队确认）

| 编号 | 决策点 | 选项 | 默认建议 |
|---|---|---|---|
| D1 | 快反射模型选型 | OpenVLA / π0 / RDT / GR00T / 暂不引入 | 阶段二前先做消融，暂用规则+小模型 |
| D2 | OCR 引擎 | PaddleOCR / RapidOCR / 商业云 OCR | **已定：RapidOCR**（实测见 11.1） |
| D3 | 捕获方式 | PrintWindow / BitBlt / DXGI Desktop Duplication | **已定：PrintWindow 默认 + ImageGrab 回退**（实测见 11.2） |
| D4 | 手柄驱动 | ViGEmBus / 系统 XInput 模拟 | 待确认许可与稳定性 |
| D5 | 隔离方案 | 同机多会话 / Hyper-V VM / 独立物理机 | MVP 同机多会话，MVP4 上 VM |
| D6 | 存储 | SQLite（现状）/ Postgres | 单机 MVP 保持 SQLite，批量上 Postgres |
| D7 | 加密要求 | 产物加密 / 目录隔离 / 审批导出 | 先目录隔离 + 导出审批 |

### 11.1 D2 OCR 引擎：已定 RapidOCR（实测证据）

测试环境：Windows 11 + Python 3.13.11 + CPU（无 GPU）+ `rapidocr-onnxruntime==1.2.3` / `onnxruntime==1.32.0`。

| 指标 | 实测值 |
|---|---|
| import 耗时（冷启动） | 4.333 s |
| 引擎初始化（加载模型） | 2.448 s |
| 首次推理 | 1.136 s |
| ROI 480×120 识别 p50 | 467 ms（5 次：427/557/435/503/477） |
| ROI 960×240 识别 p50 | 435 ms（说明耗时与分辨率弱相关，是模型固定开销） |
| 模型体积（onnx） | 13.7 MB |
| 识别准确率（合成中英混排 3 行） | 字符 15/15、整行 3/3 |

结论与依据：

1. **选 RapidOCR 作为候选默认项**：离线、纯 CPU、模型 13.7 MB、pip 可装。3 行合成中英混排样本字符 15/15、整行 3/3，仅说明该小样本链路可运行，不能推出真实游戏识别率或“无商业授权风险”；真实字体与上游许可仍需逐项核验。
2. **不选商业云 OCR**：游戏画面属未发布素材，出域违反项目数据边界；且按次计费，长时试玩成本不可控。
3. **不选 PaddleOCR 作为默认**：体积重（`paddlepaddle` wheel 104.8 MB + 依赖），部署成本高于收益。已验证 Python 3.13 存在可用轮子（`paddlepaddle-3.3.1-cp313-cp313-win_amd64.whl`、`paddleocr-3.7.0-py3-none-any.whl`），但**未实际安装运行、未测精度/耗时 → 标「未验证」**。仅当 RapidOCR 在真实游戏字体上精度不达标时作为升级路径。
4. **性能约束（重要）**：单次识别约 430–470 ms，**不能每帧调用**。MVP2 采用：
   - 只在 P0 规则层判定为 `dialogue/task/menu` 且文本哈希变化时调用；
   - 限定 ROI（底部对话框 / 任务条 / 按钮区），整帧不识别；
   - 结果按 `(frame_sig, roi)` 缓存，重复帧直接复用；
   - 目标预算：OCR 调用 ≤ 1 次/秒，每帧平均摊薄 ≤ 50 ms。

> 未验证项：真实游戏字体/描边/半透明背景下的识别率；GPU（CUDA/TensorRT）加速效果；PaddleOCR 端到端表现。

### 11.2 D3 捕获方式：已定 PrintWindow 默认 + ImageGrab 回退

测试方法：自建 tkinter 窗口（520×320，含红/绿色块与中英文字），`WindowsAdapter(capture_mode=...)` 各测 5 次。

| 方式 | p50 耗时 | 是否成功 | 被遮挡时 |
|---|---|---|---|
| PrintWindow（`PW_CLIENTONLY｜PW_RENDERFULLCONTENT`） | **9.8 ms** | 是 | **正确截到目标窗口内容** |
| ImageGrab（`ImageGrab.grab(bbox=client_rect)`） | 87.7 ms | 是 | **截到了遮挡在前的其他窗口内容（错误）** |

> 该对比基于 tkinter（GDI 渲染）窗口。对 **Chromium 等 GPU 合成窗口**，遮挡时 PrintWindow 也可能失败并回退到 ImageGrab（见 11.5.2），此时必须保证窗口前台。

结论与依据：

1. **PrintWindow 快约 9 倍**（9.8 ms vs 87.7 ms），且窗口被遮挡时仍能取到目标窗口 —— 这是自动化必需属性（试玩常需后台/多开）。
2. **ImageGrab 保留为回退**：PrintWindow 依赖 GDI 渲染，对 DirectX 独占全屏/部分 DWM 合成窗口会返回黑图或空图；`_capture()` 已实现自动回退并写 `capture.fallback=true` 便于观测。
3. 实现注意（已踩坑并修复）：`gdi32.GetDIBits` 必须显式声明 `argtypes`，否则 64 位句柄被按 32 位转换，抛 `OverflowError: int too long to convert`。
4. **DXGI Desktop Duplication 暂不引入**：仅在需要 ≥30 FPS 高频采样时才需要；试玩智能体决策频率为 1–2 FPS，当前方案已满足。
5. **Chromium（GPU 合成窗口）实测通过**：在 Edge `--app` 模式跑本地 HTML5 游戏，PrintWindow p50 **15.6 ms**、非黑图；同一时刻 ImageGrab p50 **90.7 ms** 且**截到遮挡在前的 IDE 窗口**（mean 243 vs 游戏实际 mean 25），再次验证遮挡场景必须用 PrintWindow。
6. 实现注意（已踩坑并修复）：`gdi32.GetDIBits` 必须显式声明 `argtypes`，否则 64 位句柄被按 32 位转换，抛 `OverflowError: int too long to convert`。
7. 实现注意（已踩坑并修复）：**必须声明进程 DPI 感知**（`SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`）。本机为 3200×2000 @200% 缩放（窗口 DPI=192），未声明时进程 DPI-unaware：`GetClientRect` 返回虚拟化 627×493，而 PrintWindow 按物理 1254×987 绘制，导致截图只拿到左上 1/4、内容错放；声明后 `client_size` 与 `png_size` 一致（1254×987）。
8. 实现注意：PrintWindow 从**窗口原点**开始绘制，会截进 DWM 自绘标题栏。已改为按窗口全尺寸建位图、绘制后裁到客户区。
9. **未验证**：DirectX 11/12 独占全屏游戏、Vulkan 游戏、Unity/Unreal 全屏模式下的 PrintWindow 表现；多显示器混合 DPI 场景。

### 11.3 MVP1 规则层实测性能（支撑"每帧 ms 级"）

| 输入 | `frame_stats` p50 | `classify` p50（空模板库） | `classify` p50（60 张模板） | `StuckDetector.update` p50 |
|---|---|---|---|---|
| 1280×720 | 8.99 ms | 8.0 ms | — | 2.99 ms |
| 1920×1080 | 7.41 ms | 11.1 ms | **17.66 ms** | 5.23 ms |

1080p 单帧感知链路 = PrintWindow 捕获 15.6 ms + 分类 17.7 ms（含 60 张模板）+ 卡死检测 5.2 ms ≈ **38.5 ms**，远低于 1 FPS 决策周期预算。

> 模板库规模直接影响耗时：60 张模板时若不做预筛会涨到 42 ms；已加 dHash 预筛（汉明距离 >14 直接跳过缩略图 MAE），降到 17.7 ms。生产环境建议每场景保留 3–5 张代表模板。

### 11.4 真实素材场景分类准确率（已实测）

素材来源：本地真实渲染窗口（Edge `--app` + PrintWindow，1254×987 物理像素），**非合成帧**：

| 场景 | 来源 | 张数 | 唯一画面数（sha256） |
|---|---|---|---|
| menu | `examples/demo_game` 开始菜单 | 20 | **2**（静态菜单，其余为重复采样） |
| combat | `examples/demo_game` level1（顶部红色血条，HP 递减） | 20 | 20 |
| puzzle | `tests/fixtures/thirdparty_2048`（键盘滑动产生真实棋盘变化） | 20 | 20 |

素材存放（**按分辨率分目录**）：

```
assets/scene_templates/
├── _by_res/
│   └── 1254x987/          # 该客户区尺寸专用模板（优先使用）
│       ├── menu/*.png
│       ├── combat/*.png
│       └── puzzle/*.png
└── <scene>/*.png          # 与分辨率无关的通用模板（可选，用于补齐）
```

加载优先级：`_by_res/<当前截图像素尺寸>/<scene>/` → 缺失场景回退 `<scene>/`。分类结果 `evidence.template_res` 会记录实际命中的分辨率目录，便于诊断。

> 为什么必须按分辨率分：实测同一场景在 640×500 与 800×620 窗口下，模板相似度不足以命中（UI 元素相对位置变化），menu 会退化为 unknown。按尺寸分目录后，两种窗口可各自维护模板。

采集清单与统计：`assets/_manifest_v2.json`；评测明细：`assets/_eval_heldout.json`、`assets/_eval_no_template.json`。

> 诚实标注：menu 是静态界面，无法产生 20 个不同画面，实际只有 2 个唯一帧（hover 前/后）。因此 menu 的 100% 统计意义弱，仅证明链路可用，不代表 20 个独立样本。

评测方法：**每类前 5 张作模板，其余 15 张作 held-out 测试集**（被测图绝不参与模板库），共 45 张测试。

| 条件 | 总体准确率 | menu | combat | puzzle |
|---|---|---|---|---|
| 有模板（5 张/类，同游戏留出） | **100%（45/45）** | 100% | 100% | 100% |
| 无模板（纯启发式，有限跨游戏素材探索） | 28.9% | 0% | **86.7%（13/15）** | 0% |

解读（重要）：

1. menu / puzzle 属于"需要模板"的类别（设计如此）：无模板时返回 `unknown`，**不会误贴成其他场景**（混淆矩阵里跨类误判为 0），这是安全降级。
2. combat 纯启发式 86.7%：2 张漏检发生在 HP 降到 3% 时血条几乎消失，属可解释边界；样本仅来自有限跨游戏素材，不得表述为已证明跨游戏泛化。
3. 100% 是"同游戏留出"结果，**不代表跨游戏准确率**；跨游戏泛化需要每游戏配 3–5 张模板。
4. **dialogue 未采集**：本地无带对话框的真实游戏素材，dialogue 判据目前仅由合成帧验证（`bottom_edge_ratio / edge_ratio` 比值判据，合成帧命中 1.0，2048 棋盘 0.53、菜单 0.07 均不误报）→ 标「未验证」。

#### 11.4.1 真实素材暴露并已修复的两个规则缺陷

| 缺陷 | 现象 | 修复 |
|---|---|---|
| 模板分泄漏到规则分支 | combat 模板分 0.77 未过模板阈值 0.80，却以 combat 规则阈值 0.75 命中，导致 menu 画面被判 combat | 规则分支改用启发式分数而非合并分数 |
| combat 阈值按合成帧标定，对真实血条过严 | 真实血条只占顶区 1.9%，阈值要求 6% → 真实游戏几乎不可能命中 | 改用"顶部最长横向连续红/绿条带占宽比"（实测 combat 1.3%–16%，其余两类恒为 0），阈值 1.5% |
| dialogue 被均匀纹理 UI 误报 | 2048 棋盘被判 dialogue（0.81–0.95） | 改用"底部边缘密度 / 全帧边缘密度"比值（对话框是局部文字区，棋盘是满屏纹理） |

#### 11.4.2 卡死检测真实窗口 E2E（已通过）

`demo_game` + PrintWindow 实测：

| 阶段 | 结果 |
|---|---|
| 空闲 3 帧（未执行动作） | 不报冻结（无误报） |
| 点击空白区域后第 6 帧 | 报 `frozen_screen`，`frame_repeat=6`，与 `freeze_frames` 一致 |
| 真实画面变化（切换关卡） | `anomaly=null`、`frame_repeat=0`，冻结自动解除 |
| 捕获元数据 | `capture.mode=printwindow`、`fallback=false` |

### 11.5 MVP2 OCR 接入（已实现，`playranger/core/engines/ocr.py`）

调用策略（依据 11.1 的 430–470 ms 实测，**不能每帧调**）：

1. **场景白名单**：仅 `dialogue / menu / combat / puzzle / cutscene` 触发；`loading / error / unknown / map` 直接跳过；
2. **场景 ROI**：只识别子区域，整帧不送；
3. **变化帧**：`frame_sig` 未变化时直接复用缓存，不重复识别；
4. **节流**：默认最小间隔 1 s（`min_interval_s`），窗口内若有缓存则复用，否则标记跳过；
5. **缓存**：键为 `(frame_sig, scene, roi)`，上限 256 条，超限清空；
6. **小图放大**：ROI 宽度不足 480 px 时按比例放大，避免小字识别率骤降；
7. **降级**：未安装 `rapidocr_onnxruntime` 时返回 `skipped` 原因，不抛异常、不阻断试玩。

| 场景 | ROI（归一化 x0,y0,x1,y1） | 用途 |
|---|---|---|
| dialogue | (0.04, 0.62, 0.96, 0.96) | 字幕 / 台词 / 选项 |
| menu | (0.12, 0.20, 0.88, 0.85) | 中央面板（标题/按钮） |
| combat | (0.0, 0.0, 1.0, 0.14) | 顶部 HUD |
| puzzle | (0.0, 0.0, 1.0, 0.30) | 顶部分数/提示 |
| cutscene | (0.04, 0.74, 0.96, 0.98) | 过场字幕 |

真实窗口实测（`demo_game` + PrintWindow + RapidOCR）：

| 场景 | 识别结果 | 耗时 |
|---|---|---|
| menu | `Demo Game 一个简单的示例小游戏 开始游戏` | 847 ms |
| combat（顶部 HUD 无文字） | 空结果（正确，血条不含文字） | 146 ms |
| 同一帧再取一次 | `cached=true` | **0 ms** |

运行期统计（`adapter.ocr_stats()`）：`calls / cache_hits / skips / cache_size / avg_ms`。按 1 s 节流，OCR 平均摊薄到每帧 ≤ 100 ms。

> 限制：ROI 越大越慢（menu 全屏面板 847 ms vs 顶部条 146 ms）；小游戏 UI 文字少时容易返回空结果，需配合模板或关键词表判断"该场景是否该有文字"。

#### 11.5.1 OCR 文本进入 trace 与复现断言（已实现）

`native_runner` 的 `trace.jsonl` 每帧新增字段：

| 字段 | 含义 |
|---|---|
| `scene` / `scene_confidence` / `scene_source` | 场景分类结论与来源（rule/template/anomaly） |
| `anomaly` | `black_screen` / `white_screen` / `frozen_screen` / `loading_timeout` |
| `loop_score` / `loop_level` | 卡死评分与等级（ok/retry/report/abort） |
| `ocr_text` | OCR 纯文本（顶层冗余，便于断言） |
| `ocr_elapsed_ms` / `ocr_cached` / `ocr_skipped` | OCR 开销与跳过原因 |

`summary.json` 新增 `scenes_seen`、`ocr_frames`、`ocr_texts`、`ocr_avg_ms`；`summary.md` 逐帧表增加"置信度/异常/OCR 文本"列。

复现断言（`ReActLoop._build_assertion_from_state_diff`）新增 OCR 分支，优先级：`hp` → `ocr_text` → `scene` → `score`。当 OCR 文本发生变化时，取最长 token 生成：

```json
{"type": "text_contains", "field": "ocr_text", "value": "开始游戏"}
```

真实窗口 E2E（`demo_game` + PrintWindow + RapidOCR，3 步）：

| 步 | scene | 置信度 | ocr_text | ocr_elapsed_ms |
|---|---|---|---|---|
| 1 | menu | 0.923 | `Demo Game 一个简单的示例小游戏 开始游戏` | 1239（含模型加载） |
| 2 | menu | 0.923 | 同上 | 0（缓存） |
| 3 | menu | 0.923 | 同上 | 0（缓存） |

`summary.ocr_frames=3`、`ocr_avg_ms=413`。

#### 11.5.2 调试期间确认的 3 条环境约束

| 约束 | 现象 | 应对 |
|---|---|---|
| **同名窗口会选错** | 用户浏览器开着标题含 `PlayRanger` 的 tab 时，`_find_window` 按"客户区面积最大"选中了用户的最大化窗口，截到的是无关页面 | 新增 `pid` 参数（含子进程树匹配），E2E 用 `pid=启动进程` 精确锁定 |
| **Chromium 沉浸式标题栏属于客户区** | Win11 的 Edge `--app` 窗口把标题栏画在客户区内（`offset=[13,0]`），截图顶部约 45px 是标题栏；改 `document.title` 会让模板失配 | 保持标题稳定；模板采集与运行必须同窗口形态。真实游戏通常无此标题栏 |
| **GPU 合成窗口遮挡时 PrintWindow 不可靠** | 窗口被完全遮挡时 PrintWindow 可能失败，回退 ImageGrab 会抓到遮挡在前的窗口（实测抓到 IDE 与浏览器页面） | 修正 11.2 的结论：**GDI 窗口**（记事本/tkinter）遮挡可截；**Chromium 等 GPU 合成窗口**需保持前台 |

#### 11.5.1 MVP2 期间新增修复的 2 个缺陷

| 缺陷 | 现象 | 修复 |
|---|---|---|
| loading 判据对分辨率敏感 | 800×620 窗口下静态菜单被判 `loading`，进而跳过 OCR | 收紧阈值（`edge_ratio<0.012`、`std<18`）；并注明 loading 与 menu 单帧统计高度重叠，稳定识别需模板或时序 |
| `ClientToScreen` 静默失败导致标题栏被截入 | 截图中出现 Edge 标题栏、画面整体变暗（mean 9.8 vs 24.2），combat 被误判 `black_screen` | 检查 `GetClientRect/ClientToScreen` 返回值并声明 `argtypes`；裁剪偏移为负时放弃 PrintWindow 走回退链 |

> 另注：**模板对分辨率敏感**。素材在 640×500 窗口（客户区 1254×987）采集，换成 800×620 后模板相似度不足以命中，menu 退化为 unknown。生产环境需固定窗口尺寸，或按分辨率维护模板子集。

### 11.6 公网页面感知链路冒烟（Piccolo Playground，部分验证）

目标：**ModelScope 创空间 `AgentScope/PiccoloPlayground`** 内嵌的 Piccolo Playground。

- 创空间页：`https://modelscope.cn/studios/AgentScope/PiccoloPlayground`
- 游戏站点（iframe）：`https://agentscope-piccoloplayground.ms.show/`
- 可玩游戏：Terraria、Tetris、Snake、2048、Sokoban、Othello 等
- 访问条件：**无需登录**。无需登录不等于获得自动化授权；本轮只记录页面进入与感知链路冒烟，未核实厂商授权依据，不继续扩大自动化操作。

接入要点（踩坑记录）：

| 问题 | 现象 | 解法 |
|---|---|---|
| 直接访问游戏 URL 被重定向 | `mario.html` / `terraria.html` 直接打开会跳回创空间首页 | 必须从创空间 iframe 内进入 |
| `/playground/` 硬跳返回 403 | `location.href='/playground'` → nginx 403 | 走站内 SPA 路由：点文本为 `Playground` 的 `button.tab` |
| 元素截图超时 | `canvas.screenshot()` 一直等 "element to be stable"，游戏持续渲染永不满足 | 改用 `page.screenshot(clip=...)`，clip = `iframe_box + canvas_box` |
| canvas 位置找错 | 主页面（modelscope.cn）里只有一个 107×107 图标 canvas | 必须到 `site` iframe 内查 canvas，再叠加 iframe 偏移 |

页面冒烟结果（原记录称 Snake，12 步，动作 = 点击 `Model step` 推进页面模型；OCR 实际显示 `ORCHARD`，游戏对象与标题不一致，不能据原标题认定测试了 Snake）：

| 步 | scene | 置信度 | 来源 | OCR 文本 | OCR 耗时 |
|---|---|---|---|---|---|
| 1 | puzzle | 0.99 | template | `ORCHARD 00/03` | 1579 ms |
| 2 | puzzle | 0.99 | template | `00/03 ORCHARD Updati` | 939 ms |
| 5 | puzzle | 0.942 | template | `00/03 ORCHARD Updati` | 697 ms |
| 7 | puzzle | 0.953 | template | `Collect three apples MoveO` | 814 ms |
| 11 | puzzle | 0.904 | template | `Collect three apples Move4` | 627 ms |

汇总：`puzzle 7 / unknown 3 / error 2`，OCR 命中 7 帧。

已验证范围：页面进入、iframe 定位、截图、模板分类与 OCR 链路可运行。**未验证**：游戏通关、任务成功、缺陷发现、跨游戏准确率；12 步仅是推进页面模型，不构成自主试玩成绩。

关键发现：

1. **首次运行全部 unknown**：未加模板时 Snake 棋盘被判 `unknown`（dialogue 启发式 0.65–0.71，未达 0.75 阈值）。属安全降级——不误贴标签，但 OCR 也不会触发。
2. **补 5 张真实截图作为 `_by_res/934x560/puzzle/` 模板后**，立即命中 `puzzle`（0.90–0.99），OCR 跑起来并读出真实目标与进度文本。验证了「按分辨率分目录 + 模板补齐」在公网真实游戏上可用。
3. **2 帧判为 `error`**：截图抓到页面重绘瞬间的全黑/全白。属真实采样时序噪声 → 静态异常需要连续 N 帧确认才能定性（当前是即时判定，建议后续加去抖）。
4. **`MoveO` 是 OCR 误识别**（应为 `Move 0`）：像素字体下数字与字母易混，后续可用正则后处理纠正。

试玩证据：`output/ms_playtest/snake_report.json` + `output/ms_playtest/shots/*.png`

> 仍未获得 dialogue 真实素材：Piccolo 的 7 个游戏均为解谜/动作类，无对话框场景。dialogue 判据继续标「未验证」，需等带对话的游戏或视觉小说类素材。


---

## 附录 A：核心数据结构

### A.1 `PerceptionFrame`

```json
{
  "ts": 1764400000.123,
  "frame_ref": "frames/000123.png",
  "thumb_ref": "frames/000123_s.png",
  "dhash": "a1b2c3d4e5f6a7b8",
  "window": {"hwnd": 123456, "client_rect": [0,0,1920,1080], "dpi_scale": 1.25},
  "scene": {"label": "dialogue", "confidence": 0.92, "source": "vlm"},
  "ocr": {"task_text": "找到守卫并出示通行证", "hp": "87/100", "options": ["出示通行证", "询问"]},
  "entities": [{"name": "守卫", "bbox": [0.52,0.41,0.09,0.18], "type": "npc"}],
  "anomaly": null,
  "loop_score": 0.12
}
```

### A.2 `Subgoal`

```json
{
  "subgoal_id": "sg-003",
  "intent": "与守卫对话并选择出示通行证",
  "precondition": {"scene": "dialogue"},
  "expected_visual": {"ocr_must_contain": ["放行"], "scene": "dialogue", "forbidden": ["error_popup"]},
  "timeout_s": 60,
  "max_attempts": 3,
  "on_fail": "replan",
  "status": "pending",
  "attempts": 0,
  "evidence_refs": []
}
```

### A.3 `StepRecord`

```json
{
  "step": 12,
  "subgoal_id": "sg-003",
  "ts": 1764400002.456,
  "perception_ref": "frames/000123.json",
  "action": {"type": "click", "params": {"x": 0.61, "y": 0.72}},
  "validator": {"ok": true, "reasons": []},
  "settle_ms": 180,
  "assertion": {"ok": false, "detail": "ocr miss: 放行", "attempt": 1},
  "memory_write": "failure"
}
```

### A.4 `Anomaly`

```json
{
  "anomaly_id": "an-0007",
  "type": "interaction",
  "subtype": "click_ineffective",
  "severity": "P1",
  "first_seen_step": 12,
  "screenshot_ref": "bugs/an-0007/frame.png",
  "prev_frames": ["bugs/an-0007/frame-2.png", "bugs/an-0007/frame-1.png"],
  "action_log_ref": "bugs/an-0007/actions.jsonl",
  "state_snapshot": {"scene": "menu", "loop_score": 0.91},
  "repro_hint": "从主菜单重复点击『开始』5 次"
}
```

### A.5 SSE 事件扩展

| 事件 | 载荷 | 用途 |
|---|---|---|
| `subgoal_start` | subgoal_id, intent | UI 展示当前子目标 |
| `subgoal_verify` | subgoal_id, ok, detail | 实时达成率 |
| `anomaly` | anomaly 摘要 | 实时告警 |
| `loop_break` | loop_score, action | 熔断可视化 |
| `env_changed` | window/dpi | 环境漂移提示 |

---

## 附录 B：与需求文档的逐条对照

| 需求条目 | 本文对应 | 覆盖状态 |
|---|---|---|
| 3.1 感知（采样/场景/物体/UI/异常/OCR） | 5.1、6.1、6.2 | 已覆盖 |
| 3.2 记忆（短期/长期/状态机/防循环/导出） | 5.2、6.7、6.8 | 已覆盖 |
| 3.3 规划（分解/重规划/因果/子目标+成功特征） | 5.3、6.9 | 已覆盖 |
| 3.4 动作（离散/连续/直接输出/执行/实时/限流） | 5.4、6.4、6.5、6.6 | 已覆盖 |
| 3.5 评估（校验/异常清单/策略/物料） | 5.5、6.10 | 已覆盖 |
| 4 模型（VLA/泛化/数据/指标） | 7、6.12、6.13 | 已覆盖，选型待定 |
| 5 运行环境（Windows/Linux/VM/调度/隔离） | 5.6、6.11 | 已覆盖 |
| 6 硬性边界 | 6.11、10 | 已覆盖（含技术强制） |
| 7 里程碑 | 9 | 已覆盖 |

---

## 附录 C：文档自检（证据状态）

| 项 | 状态 |
|---|---|
| 架构与模块映射均对应仓库真实文件 | 已核对（`playranger/**` 模块实际存在） |
| API 路径均来自 `console.py` 真实路由 | 已核对 |
| 性能/延迟数值 | **未实测**，为设计预算 |
| 开源 VLA 候选的许可/显存 | **待确认** |
| 新增表结构迁移脚本 | **未实现** |
| 评测门禁脚本 `scripts/eval_gate.py` | **未实现** |
| 端到端指标（G1–G6） | **未验证** |
