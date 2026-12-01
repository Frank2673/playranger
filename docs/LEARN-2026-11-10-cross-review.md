# 交叉评审：从 11-10 另一轮改动中提取的做法（2026-11-10）

> 读过：`PROJECT-BOUNDARIES.md`、`AUDIT-2026-11-10.md`、`PATROL-AND-VAULT.md`、`RESEARCH-2026-11-10.md`，
> 以及代码面 `patrol.ts` / `patrol-schema.ts` / `document-vault.ts` / `clean.ts` / `paths.ts` / `build-info.ts` / `cli.ts` 的改动。
> 本文只记"可迁移的做法"与"我要改的地方"，不重复他们的结论。

---

## 1. 十一个值得抄的做法（按对我的价值排序）

| # | 做法 | 原文/代码证据 | 为什么强 | 我怎么用 |
|---|---|---|---|---|
| 1 | **边界文档先行** | `PROJECT-BOUNDARIES.md`：夹具 ≠ 产品功能，Regex Realm ≠ 本项目进度 | 先把"不是什么"写死，后面所有汇报都不会漂 | 我的 T2 文档已有"不做清单"，但缺**对象边界**（夹具/外部游戏/工具自身）→ 补一节 |
| 2 | **发现优先 + 未解决显式** | `AUDIT` 开篇 P1「泛化能力仍受宝箱协议约束（**未解决**）」 | 不把已知硬伤藏在"能力矩阵"里 | 我的 C1–C8 要标"当前未解决"，不能只写目标 |
| 3 | **结论边界列** | `PATROL` §2 表：每条检查都配「证据 / 结论边界」 | 「执行成功 ≠ 玩法正确」这类话必须写进产品文档，否则用户会误读 | 复现记录的成功只证明"可重放"，不证明"游戏正确" → 写进契约文档 |
| 4 | **基线三态语义** | `introduced / persistent / notObservedThisRun`，并注明"没再看到 ≠ 已修复" | 这是基线比较最成熟的语义，避免"绿了就说明修好了"的假结论 | 我的 `expected.outcome` 只有 PASSED/DEFECT；**结果比较**要引入三态（D3 做） |
| 5 | **显式计划，不猜目标** | patrol plan 必填 `targetId / targetKind / buildLabel / url / viewport / readySelector / timeoutMs` | 无计划就不猜你要测谁——这直接消灭"跑错项目"类事故 | repro 的 `target` 已有 game/platform/url/buildHash；**缺 targetKind** → 加 |
| 6 | **动作白名单，无任意 JS/Shell** | 只允许 click / 有限按键 / wait / assert-visible / assert-text | 把"测试工具"变成"不可执行任意代码的测试工具"，这是能进企业网络的前提 | 我的 ui 通道 schema 是泛型 `type`；**执行侧**必须维护白名单（D3） |
| 7 | **诚实局限写进正文** | 「哈希只检测修改，不能证明来源可信」「本地保护不是 Git/异地备份」 | 先自曝天花板，用户才信你其它的断言 | 契约 §5 已写安全边界；补一条"哈希 ≠ 防伪造" |
| 8 | **不使用完成百分比** | `AUDIT` §2 末：「避免把不同风险和未知压成一个误导数字」 | 百分比会把 P1 未解决项平均掉 | 我的日程已改成"命中 N/M、before→after"；再补一句"不出完成度百分比" |
| 9 | **环境失败 ≠ 产品缺陷，且不隐去** | 沙箱内 11 条 CLI 子进程测试失败，授权后在沙箱外复跑 132 项全过 | 分类正确 + 如实披露，比"全绿"更可信 | 我的 tuning 超时事件按同一口径记录（隔离复跑 221ms） |
| 10 | **单一工具内的串行模块 + 人工裁决** | `AUDIT` §3：不是偷偷启动多个自治代理 | 避免"AI 团队"话术与实际实现脱节 | **我的 DESIGN 写"10 工位 Agent 团队"要改名**：流水线模块 + 人工裁决 |
| 11 | **未来日期文档不当里程碑** | 仓库有 `FREEZE-2026-11-26.md` 等，明确"不篡改他人历史，也不以文件名宣称已完成" | 防止用文档标题冒充进度 | 我的 `docs/journal/*` 也有未来日期 → 冻结记录一律以复跑为准 |

**思考深度上最值得学的一点**：他们把"我能做什么"和"我证明了什么"分成了两张表，并且在第二张表里主动降低自己的结论强度。这比多加十个功能更能换来付费信任。

---

## 2. 我不同意/要补的三处（建设性）

### 2.1 巡检 URL 禁 query，与真实关卡 URL 冲突

`PATROL-AND-VAULT.md` 规定 plan 的 `url` 不允许 query/hash。但 L6 必须用 `?level=6` 才能进关（`l6.ts` 的 `levelUrl` 就是这么拼的）。

**建议分层**，而不是一刀切：

| 场景 | 规则 |
|---|---|
| 巡检（patrol） | 仍禁 query/hash：巡检是"页面级"检查，参数会改变被测对象 |
| 游戏目标（repro / l6） | 允许 **loopback + 参数白名单**（如 `level`、`scenario`），其余参数拒绝 |

理由：同一条"不许带参数"的规则，在巡检里是安全，在游戏测试里是功能缺失。

### 2.2 `docs-restore-copy` 只导出副本 → 用户要的"一键回滚"没有落点

现在的语义是"恢复 = 另存一份"，安全性满，但用户误删文档时的动作是"再手工拷回去"，反而多一步出错机会。

**建议**：保留默认只读导出，新增显式覆盖模式 `--overwrite`，并且必须满足三条：
1. 前置校验快照对象哈希（坏块拒绝）；
2. 覆盖前校验目标文件当前哈希与"删除时记录"一致，不一致则拒绝（防并发覆盖）；
3. 先把当前版本再做一次快照，再写入（可反悔）。

这比"永不覆盖"更实用，也不牺牲安全语义。

### 2.3 `targetKind` 缺 `engine-build`

现有三值（tool-self-test / test-fixture / external-game）覆盖不到"Unity/UE 打包产物"。我的 repro `platform` 与 `buildHash` 正好补这一格。建议映射表：

| patrol.targetKind | repro.target |
|---|---|
| tool-self-test | game=grid-fixture，platform=headless |
| test-fixture | game=l6 / grid-maze，platform=webgl |
| external-game | 任意 game，platform=webgl/desktop |
| （缺）engine-build | platform=desktop，buildHash 必填 |

---

## 3. 据此对 T2 方案的六条修订

| 编号 | 修订 | 影响的天 |
|---|---|---|
| **R1** | 复现结局增加 `PASSED`（正确路径也要能固化为回归用例） | D2 ✅ 已做 |
| **R2** | 身份剔除 `createdAt`（否则同一复现无法去重） | D2 ✅ 已做 |
| **R3** | 结论边界成对写：复现只证明"可重放"，不证明"游戏正确" | 全部文档 |
| **R4** | 基线比较引入三态（introduced / persistent / notObserved） | D3、D24 |
| **R5** | "Agent 团队"改称"流水线模块 + 人工裁决"，并声明不是自治代理 | DESIGN §5，D38 桌宠口径 |
| **R6** | URL 规则分层（巡检严格 / 游戏目标白名单参数） | D3、D21 |

---

## 4. D2 实测（本次改动 + 真实跑）

| 项 | 实测 |
|---|---|
| 改动文件 | `repro.ts`（+PASSED、+draftDigest、+draftFromUiRun、字符集与 ticks 放宽）、`webgl-adapter.ts`（+DEFAULT_VIEWPORT 单一事实源）、`l6.ts`（逐步入档 + 写 `repro.json` + 报告新增 Repro 段） |
| 新增用例 | `tests/repro.test.ts` **30 项**（D1 25 + D2 5），全过 |
| 全量 check | **27.8s DONE PASS**（tsc 4.9 / test 16.0 / build 5.5），172 项 |
| 真实 L6 跑 | **27.7s**，`success=true / trap=true / p95=7ms / consoleErrors=2` |
| 产出 | `runs/l6-*/repro.json`：`id=repro-13006524a082`、`outcome=PASSED`、`steps=6`、`platform=webgl`、`ruleIds=l6.sequence_valid,l6.decoy_trap` |

**过程中被真实数据纠正的两个契约错误**（都不是猜的，是跑出来的）：

1. `ticks` 上限 600 → 实际 L6 用 900（15 秒仿真）→ 放宽到 3600；
2. `target`/`actionId` 字符集不含 `*` `+` → 真实诱饵名是 `Token_S1_decoy_*` / `Token_S3_decoy_+` → 放宽，但仍禁空白、斜杠、引号。

**结论边界**：以上证明"一次真实浏览器运行可以产出结构合法、逐步可对账的复现记录"；**不证明**它已经能在另一个构建上重放出同一现象（那是 D3 的判据）。
