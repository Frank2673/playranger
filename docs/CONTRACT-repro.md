# 复现契约（Repro Contract v0.2）

> 实现：`packages/runner/src/repro.ts` ｜ 测试：`tests/repro.test.ts`、`tests/repro-sampling.test.ts` ｜ 版本：`0.2`（2026-11-10 修订，D4 采样口径收敛）
> 本文只描述**数据契约**；命令接线在 D3/D7 完成，届时另行更新帮助文本。

---

## 1. 它解决什么

把「一次失败」变成**一份可重放、可最小化、可固化为回归用例的记录**。  
判断标准只有一句：**别人拿着这份记录，在同构建上能重跑出同一现象。**

## 2. 三个"不存"（比存什么更重要）

| 不存 | 原因 | 替代 |
|---|---|---|
| 原始 console / 引擎日志全文 | 无界、含本机路径、体积不可控 | 只存每步 `stateHash` + 事件 id 序列（D8 的摄入层负责归一化） |
| 本机绝对路径、盘符、`..` | 证据包会外泄目录结构 | `source.ref` 只允许项目内相对路径 |
| 截图/视频本体 | 体积大、可重录 | 存引用与哈希，不存二进制 |

## 3. 字段表

| 字段 | 类型 | 约束 | 为什么需要 |
|---|---|---|---|
| `protocolVersion` | enum | 当前 `"0.2"`；`"0.1"` 为 legacy（可读、不混比）；其它一律 `REPRO_INVALID` | 采样口径变了 `stateHash` 语义就变了，必须能判别，不靠猜 |
| `id` | string | `^repro-[a-f0-9]{8,64}$` | **由内容摘要派生**，同一复现不会分裂成两个 id |
| `createdAt` | string(10–40) | ISO 时间 | 排查"哪次改动之后开始失败" |
| `source.kind` | enum | `manual / artifact / log / promote` | 区分来源：手写、证据包、玩家日志、固化 |
| `source.ref` | string? | ≤200，**不得绝对路径/含 `..`** | 指向来源，可追溯 |
| `target.game` | string | `^[a-z0-9][a-z0-9-]{0,63}$` | 换游戏就换记录，不混用 |
| `target.platform` | enum | `webgl / desktop / headless` | 决定驱动方式 |
| `target.url` | string? | webgl 必填且**只允许回环**；其它平台必须为空 | 防止测试误打线上 |
| `target.buildHash` | string? | 64 位小写十六进制或 `null` | 工作树未提交时用 `null`（不伪造 hash） |
| `target.viewport` | object? | 320–7680 × 240–4320，dpr 0.5–4 | 视觉/布局类缺陷与分辨率强相关 |
| `timing.timestepMs` | int | 1–1000 | 复现的核心：固定步长 |
| `timing.maxSteps` | int | 1–10000，且 ≥ 实际步数 | 防"记录本身超预算" |
| `timing.settleMs` | int | 0–60000 | 每步后的稳定等待（入场动画、加载） |
| `timing.prepareMs` | int? | 0–120000 | 首个动作前的固定等待（规则卡驻留等）；0.1 / 0.2 均可选，缺省按 0 处理 |
| `seed` | int 或 string | 0–2147483647 / `^[A-Za-z0-9._:-]{1,64}$` | 随机源必须钉死 |
| `steps[]` | 数组 | 1–1000，`index` **从 0 连续** | 顺序即语义 |
| `steps[].action.channel` | enum | `grid / ui` | 两套驱动，互不冒充 |
| `steps[].action.action` | 判别联合 | grid ⇒ 协议层 `ActionSchema`；ui ⇒ `{type,target?,ticks?,actionId}` | 复用既有动作语义，不造第二套 |
| `steps[].waitMs` | int | 0–60000 | 单步额外等待（异步加载） |
| `steps[].stateHash` | string? | 16–64 位小写十六进制或 `null` | 逐帧对账、定位首个分叉 |
| `steps[].note` | string? | ≤200 | 人读备注（不含路径） |
| `expected.outcome` | enum | 与证据包 `status` 同值集 | 复现要证明"哪种失败" |
| `expected.ruleIds` | string[] | ≤20，每条 ≤120 | 断言可回溯到规则 |
| `notes` | string? | ≤2000，**不得含盘符路径** | 给人看的背景说明 |

## 4. 身份与摘要（关键设计）

- **身份 = 场景内容**：`reproDigest()` 先剔除 `id` 与 `createdAt`，再对规范化 JSON 求 SHA-256。剔除理由：`id` 由摘要派生不能自我引用；`createdAt` 每次录制都不同，若算进去则同一复现永远无法去重。
- **id 由摘要派生**：`repro-` + 摘要前 12 位。同一份内容 → 同一个 id。
- **规范化**：复用协议层 `canonical()`（键排序），因此**键序不影响摘要**。
- 推论：改一个 `waitMs`、改一个动作、改一个断言，摘要必变；只改 id 或 `createdAt`，摘要不变。

## 5. 安全策略（形状校验之后单独执行）

| 规则 | 触发 | 错误码 |
|---|---|---|
| `source.ref` 是绝对路径（`C:\`、`/`、`\\\\`）或含 `..` | 拒绝 | `REPRO_LEAK_PATH` |
| `notes` 出现盘符路径 | 拒绝 | `REPRO_LEAK_PATH` |
| `platform=webgl` 但 `url` 为空 / 非法 / 非 http(s) / 非回环 | 拒绝 | `REPRO_INVALID` |
| `url` 带 `#hash`、参数重复、或出现白名单外参数 | 拒绝（白名单：`level=1-99`、`scenario=[a-z0-9-]`） | `REPRO_INVALID` |
| 非 webgl 平台却带 `url` | 拒绝 | `REPRO_INVALID` |

> 为什么把安全和形状分开：形状错误是"用户写错"，路径泄漏是"安全边界"，两者的提示语完全不同（见 `errors.ts`）。

## 6. 正反例（与测试一一对应）

**正例（10）**：最小记录可 finalize；ui + webgl 回环可用；键序不影响摘要；改 id 不改摘要；改动作换摘要；三步连续 index；`buildHash` 可空；outcome 与证据包值集一致；`stateHash` 16 位可接受；草稿严格拒绝多余字段。

**反例（15）**：版本写错、空 steps、index 跳号、步数超 `maxSteps`、`ref` 绝对路径、`ref` 含 `..`、`notes` 带盘符、多余字段、草稿自带 id、webgl 缺 url、webgl 外网地址、非 webgl 带 url、ui `type` 大写、grid 缺 `expectedStateId`、`stateHash` 非十六进制、`timestepMs=0`。

## 7. 版本化约定

1. **只加字段不怕**：新增可选字段不提升版本；新增**必填**字段或改语义必须提升 `REPRO_PROTOCOL_VERSION`。
2. **通道用判别联合**：新增平台/输入通道时加 `channel` 分支，不改既有分支的形状（沿证据包 0.1/0.2 的教训）。
3. **旧记录永久可读**：解析器必须能读所有历史版本；不认识的版本明确报 `REPRO_INVALID`，不做"尽力而为"的降级猜测。
4. **改采样函数必须升版本**：`stateHash` 是采样口径的产物；换采样函数（`awaitCommitted` → `sampleObservation` / 0.1 → 0.2）即改变其语义，必须提升 `REPRO_PROTOCOL_VERSION` 并在重放入口拒绝旧记录混比，不静默升级、不删除旧记录（见 §9.1）。

## 8. 后续怎么用（D2/D3/D7）

- **D2 记录**：`l6` 逐帧写 `stateHash`，产出本契约的草稿 → `finalizeRepro`。
- **D3 重放**：按 `timing` 推进，逐步比对 `stateHash`，首个不一致即分叉点。
- **D7 固化**：把 finalize 后的记录写进证据包，成为永久回归用例；`expected.ruleIds` 是它的验收条件。

---

## 9. 重放判定（D3 已实现）

### 9.1 状态摘要口径（录制/重放必须共用）

**分两层，只有离散层参与判定**：

| 层 | 内容 | 用途 |
|---|---|---|
| **离散层** `discreteDigest` | `level`、`status`、`actionId`、`legalActions`、`gate`（pattern/submitted/nextStation/sequenceValid/failCount）、`tokens[].{name,token,isDecoy,station,armed}` | **判分叉的唯一依据** |
| **位置层** `playerPosition` / `positionDelta` | 玩家 `x/y/z` | 只上报偏移量（米），**不参与判定**（连续量会抖，用它必然误报） |

**采样时刻（D4 / 0.2）**：`l6.ts`（录制）、`repro-replay.ts`（重放）、`sequence-run.ts`（D6 序列执行）**共用单一 `sampleObservation`**，收敛条件为「离散投影连续稳定 K 次 **且** `grounded` 连续稳定 K 次」；K 与轮询间隔由 `repro.ts` 的同一组导出常量（`SAMPLE_STABLE_COUNT` / `SAMPLE_GAP_MS` / `SAMPLE_MAX_READS`）给出，任何一侧不得另设判据。瞬态字段（`frame`、`perf`、`time`、`timestamp`、`elapsedMs`）在任何层都被剔除。

`grounded` 只用于收敛判定，并写入 `verdict.json` 的 `sampling.diagnostics[]`；**绝不进入 `discreteDigest`**（它是物理瞬态，进哈希必然制造假分叉）。`settled=false` 表示该步读满上限仍未稳定，属降级采样，报告如实标注、不得当作干净证据。

**为何废弃「等第一次变化」**：0.1 的 `awaitCommitted` 把采样点钉在拾取/计数刚提交的过渡态上；玩家若仍在跳跃/下落（`grounded=false`），该瞬态在两次运行之间不可复现，分叉点随轮次后移（实测 `matched 4/6`，第 1→2→3 步）。收敛到静止态才是对账的正确采样点。

**协议版本与旧记录**：`0.2` = 上述稳定采样口径；`0.1` = 旧「等变化」口径。解析器经 `REPRO_READABLE_VERSIONS` 永久可读旧记录（`parseRepro` 接受两者，未知版本仍 `REPRO_INVALID`），但 `runReproReplayRecord` 在**开浏览器之前**调用 `assertSamplingCompatible`，对 legacy 记录抛 `REPRO_LEGACY_SAMPLE_MISMATCH`：旧记录不删除、不静默升级、不与新口径混比。`takeSteps` 保留输入版本，避免「截断」把 0.1 悄悄升级成 0.2。

**不可放宽的失败条件**：不得为凑 `matched 6/6` 再剔除 `status` / `actionId` / `legalActions` / `gate.*` / `tokens[].armed` 等玩法语义字段；该约束由 `tests/repro-sampling.test.ts` 的显式断言守住（任一字段变化必须换摘要），只允许剔除瞬态字段与连续坐标。

### 9.2 判定五态

| 状态 | 条件 | 含义 |
|---|---|---|
| `same` | 全部可比步骤一致，且录制期望 `PASSED` | 行为一致 |
| `introduced` | 出现分叉，且录制期望 `PASSED` | 回归 |
| `persistent` | 出现分叉，且录制期望缺陷 | 缺陷仍在 |
| `notObserved` | 全部一致，但录制期望缺陷 | **这次没重现，不等于已修复** |
| `insufficient` | 步数不足 / 无可对账哈希 / 就绪超时 | 覆盖不足，**不能当通过** |

### 9.3 实测结果与限制（D4，2026-11-10 真实运行）

**G1 本轮实测**：同一份 `0.2` repro（`repro-bc0195faaa88`，6 步，L6，viewport 1280×720，browser channel=msedge）独立冷启动**连跑 10 次**，逐次 `verdict.json` 留证：

- **10/10 `state=same`、`matched 6/6`、`divergenceIndex=null`**；分叉点不再随轮次后移（原 `matched 4/6`、第 1→2→3 步）。
- `maxPositionDelta` 0.01–0.04 m；`readyMs` 10–37 ms。
- **诚实边界**：10 次中 2 次各有 1 步 `settled=false`（降级采样），两次都是 `keyStableCount=24`（离散投影早已稳定）但 `groundedStableCount=1`（grounded 高频翻转）读满窗口；哈希仍 6/6 一致，但这 2 步证据强度不足，按「全程干净收敛」口径为 **8/10**。`grounded=false` 在 10 轮各步普遍出现（3–6/10 轮），不参与哈希。
- **G3/G4 构造性真实重放 4/4 语义正确**：DEFECT 全一致 → `notObserved`；PASSED 改一处 → `introduced`（第 3 步）；DEFECT 改一处 → `persistent`；无哈希 → `insufficient`（`matched 0/6`，缺覆盖未计入通过）。
- **G5**：`npm run typecheck` PASS；最终 `npm test` **32 文件 / 217 项全过**（改动前基线 30 文件 / 197 项；期间有并行新增测试文件，增量不全属本轮）。

**达成原因**：把 `arrived` 后「等第一次变化」换成录制 / 重放 / D6 共用的 `sampleObservation`（离散投影稳定 K 次），采样点不再钉在拾取提交的过渡态；`discreteDigest` 只用离散状态判分叉，位置只报偏移。

**仍属限制（不得外推）**：

- 结论只在**单一构建（工作树未提交）、单一 L6 场景、单一视口、单一浏览器 channel** 下成立；不证明跨构建 / 跨场景 / 跨视口 / 跨端可复现，也不证明玩法正确。对外宣称产品级「同构建确定性重放」之前，需补 ≥2 构建、≥2 场景与多视口验证。
- `grounded` 作为**硬收敛条件**属过度约束：实测它高频翻转、拖满采样窗口，却不影响哈希。建议下一轮评估降为软诊断（主条件只用离散投影稳定）；本轮按既定规格保留。
- 位置偏移只作参考、不设阈值断言；`settled=false` 的降级步骤不得当作干净证据。
- `notObserved` ≠ 已修复、`insufficient` ≠ 通过，见 §9.2 与 `report.md` 结论边界。
