# 全链路提示词工程：把「提示词」写成可校验的契约

> 2026-11-12 · 配套 surface：`review`（审查台）。配套文档：[DASHBOARD.md](DASHBOARD.md)、[REVIEW-BENCH.md](REVIEW-BENCH.md)。
> 本文回答一个问题：**如果让一个模型来搭「游戏自动化试玩与检测 Agent」，每一层该给它什么提示词？**
> 答案不是六段角色扮演文字。在这个仓库里，提示词被编译成六种东西：协议、边界清单、证据字段、Zod schema、反证、和一张要人签字的表。
> 自然语言只保留在最外层——因为内层的每一句自然语言，模型都可以「理解性服从」，而 schema 不能。

---

## 0. 一个前提：提示词的失效模式不是「不听话」，是「太听话」

模型对提示词的服从是语义级的：你写「请如实报告」，它会在缺数据时给你一个看起来如实的 0；
你写「不要 hallucinate」，它会把 `notObserved` 理解成「问题已经不在了」。
这三种失效在本项目里都真实出现过，并且都被一条**可执行约束**钉死，而不是被一句更恳切的提示词钉死：

| 真实失效 | 语义级提示词为什么挡不住 | 本项目的可执行约束 |
| --- | --- | --- |
| 把「复现成功」当「游戏健康」 | 「请区分复现与健康」是一句需要理解的话 | `repro-replay / repro-minimize / matrix` 的 pass 不进基线检查面（`BASELINE_SURFACES` 白名单，dashboard.ts） |
| 把 `notObserved` 当「已修复」 | 「没观察到不等于修好」仍需模型自觉 | 六态比较枚举 `regression/fixed/unchanged/not-run/unverifiable/incomparable`，`notObserved` 单独成态 |
| 把「更短仍能复现」当「玩法正确」 | 「短不等于对」是语义判断 | minimize 关卡固定反证：「『更短仍能复现』被当成『玩法正确』了吗？」state 恒 cleared 且写明理由 |

所以全链路提示词的设计原则只有一条：**每一层提示词，都要有一个「违反它会红」的落点。** 没有落点的提示词等于没写。

---

## 1. 六层契约（L0 → L5）

### L0 世界层：状态转移必须过判据，模型无权改判据

- 提示词形态：不是文字，是协议。`protocolVersion`、`Snapshot{protocolVersion,rng,state,receipts}`、`verifyTransition(before,transition,after)`。
- 落点：`packages/protocol/index.ts`、`packages/runner/src/oracle.ts`。
- 给模型的话（编译后）：「你可以提议动作，不可以提议判据。判据文件在保护清单里。」
- 违反时的表现：`repair` 的 `protectedFilesUnchanged=false` → 审查台 G4 反证命中 → 退出码 1。
- 保护清单实证：`repair.ts` 的 `protectedPaths` 含 `oracle.ts`、`model.ts`、`chest.ts`、`scene.ts`、美术 svg。

### L1 角色层：每个角色的「不许做」比「要做」长

- 一大脑、双引擎（试玩 + 视觉）、三层自修正 L1/L2/L3。角色提示词的核心是否定句：
  - 试玩引擎：不许把「恢复成功」抹掉缺陷（恢复是过程，缺陷是事实）。
  - 视觉引擎：无 T2/T3 接地时输出 `GROUNDING_UNAVAILABLE` 并停止，**不从像素猜对象**。
  - 修复角色：`provenance` 必须如实写 `deterministic-recipe (not AI)` 或 `model-selected-recipe`；不许暗示自主修复。
  - 任何角色：不许裁决美术风格（契约由人写）。
- 落点：`asset-truth.ts`、`repair.ts`、`l6.ts`。
- 违反时的表现：审查台 G4 的反证「这是 AI 自主修复吗？」直接把 `provenance` 摆到人面前。

### L2 证据层：说任何一句话，都要带「我在哪看到的」

- 提示词形态：字段义务。每个非空结论带 `runId + file + field + sha256`；读不到写 `null` / 「未提供」，不写 0、不写 false。
- 三纪律：**不猜**（读不到就是 null）、**不混**（buildHash 只认 64 位 hex、minimized.json 的 id 不是源缺陷 id）、**可追**（`sources` 记 `文件:字段`）。
- 落点：`identity.ts`（`IDENTITY_FILES` 白名单 + `cleanReproId/cleanHash/cleanCommit`）、`review.ts` 的 `EvidenceCell`。
- 违反时的表现：`tests/review.test.ts`「证据格哈希等于文件真实 sha256」——哈希对不上就是编的。
- 真实案例：历史 `repair` 产物没有 reproId，于是它们**归不到任何缺陷链**。审查台不猜，而是写「语料里有 N 个 repair 运行，缺 reproId，归不到这条链」。身份缺口被显式报出，而不是被一个看起来合理的归属掩盖。

### L3 输出层：Zod 即提示词，`strict()` 即「不许自由发挥」

- 提示词形态：schema。`ReviewRecordSchema.strict()` 拒绝任何多余字段——模型想加一句「overall: looks good」都加不进来。
- 落点：`review.ts` 的 `ReviewDecisionSchema` / `ReviewRecordSchema`；`repro.ts`、`artifact.ts` 同理。
- 给模型的话（编译后）：「你的输出只能是这些键。多一个键＝整份作废。」
- 违反时的表现：`REVIEW_RECORD_INVALID`，整份记录拒收，不做部分接受。
- 同源守卫：`GATE_IDS` 与 `ReviewDecisionSchema.shape.gate.options` 必须一致（tests/review.test.ts 第一条），防止「页面有六关、契约只认五关」。

### L4 自检层：每条主张配一条「什么会推翻它」，并写明查没查

- 提示词形态：反证清单。`Falsifier{question,state,detail,cell}`，state ∈ `cleared / triggered / unchecked`。
- 关键语义：**unchecked ≠ 已排除**。没跑的检查就写没跑，不许默认 cleared。
- 置信度由证据算出，不抄工具自己的状态字符串：步数没跑完、采样退化、反证没跑 → 一律 `partial`。
- 两轴分离：`verdict`（主张成立吗）× `confidence`（证据够不够）。「确知没固化」= unknown + verified；「不知道」= unverified。这两者混在一起，就是橡皮图章的起点。
- 落点：`review.ts` 六个 gate builder；`tests/review.test.ts` 覆盖缺口/退化/分叉/越界/身份缺口五种降级。
- 违反时的表现：反证命中 → 退出码 1，页面置红，等人裁决。

### L5 交接层：自然语言唯一合法的入口，是人的签字

- 提示词形态：一张表 + 三条硬约束。人在页面上裁决，但：
  1. 必须指认一个**真实存在的证据格**（`basis{runId,file,field}` 要在该关证据表里命中）；
  2. 驳回必须写理由；
  3. 记录绑 `reviewSha256`（证据指纹），证据一变旧裁决自动失效。
- 落点：`renderReview`（离线页面）+ `validateRecord`（回流校验）。
- 为什么离线：页面不联网、不起服务；生成 JSON → 人存盘 → `review --record` 校验回流。审查权在人手里，不在一个会过期的会话里。
- 违反时的表现：六个错误码 `REVIEW_RECORD_INVALID / WRONG_CHAIN / STALE / DECISION_DUPLICATE / BASIS_UNKNOWN / NOTE_REQUIRED`，每个都带「下一步做什么」。

---

## 2. 层间关系：为什么是编译，不是串联

```
L0 协议 ──产生──> L0 产物(runs/<id>/)
                    │  只读
                    ▼
L2 证据字段 ──归集──> L1 账本(ledger.json / review.json)   ← 所有数字在这里出生
                    │  只渲染
                    ▼
L3 schema 校验 ──> L2 页面(index.html) ──> L5 人的裁决(JSON) ──回流──> L1 账本
                    ▲
L4 反证 ──贯穿──┘（每一层的主张都带反证）
L1 角色边界 ──约束──> L0 产物的写入者（执行器/修复器）
```

三条不可越界的边：

1. **L2 页面不产生新事实。** 页面里的每个数字都能在内嵌账本里找到原格；视图层只做排版与置灰。
2. **任何层不改 L0 判据。** 判据在保护清单里；改判据＝改验收＝必须人来。
3. **L5 的裁决不自动合并。** 修复永远是 `PATCH_VALIDATED_PENDING_REVIEW`；人的 accept 只是记录，不是 merge。

---

## 3. 模型侧提示词模板（可直接抄，但每句后面都有落点）

给「搭这套工具的模型」的 system 片段。注意每一句括号里的落点——没有落点的句子请删掉：

```text
你是游戏自动化试玩与检测 Agent 的构建者。遵守以下契约，违反任何一条都会使产物被拒收：

1. 判据只读。verifyTransition / oracle / 保护清单里的文件，你只能调用，不能修改。（L0；repair.protectedFilesUnchanged）
2. 缺数据写 null 或「未提供」。禁止用 0、false、空数组顶替缺失。（L2；EvidenceCell.value=null）
3. 每个结论带 runId+file+field+sha256。给不出来源的结论不要写。（L2；sources / 证据格哈希测试）
4. 身份不猜：buildHash 只认 64 位 hex；minimized.json 的 id 不是源缺陷 id；读不到项目就写认不出。（L2；identity.ts）
5. 输出只用给定 schema 的键，strict 拒收多余键。（L3；ReviewRecordSchema.strict）
6. 每条主张配一条反证，写明 cleared/triggered/unchecked；没跑就写 unchecked。（L4；Falsifier.state）
7. 置信度从证据算：步数没跑完/采样退化/反证没跑 → partial；不许抄状态字符串。（L4；gate builder）
8. 复现成功≠健康；notObserved≠已修复；更短≠正确。这三句有对应的枚举与白名单，不要用语义绕过。（L4；BASELINE_SURFACES / 六态 / 固定反证）
9. 修复 provenance 如实写；不暗示 AI 自主修复；不碰美术与地图；不写原项目。（L1；changeScope 三字段）
10. 最终裁决交人：页面离线生成 JSON，人指认证据格、驳回写理由、绑证据指纹。你不替人签字。（L5；validateRecord 六码）
```

这十句就是「全链路提示词」。它们的特别之处在于：**删掉任何一句，都有一个测试或退出码会红。** 提示词第一次变成了可回归的东西。

---

## 4. 可复算性：提示词的版本号是哈希

- 同一份 L0 重跑，L1 账本可复算；审查指纹 `reviewSha256Of` 只覆盖证据本体（链/六关/对齐尺/越界尺/规则），**不含生成时间**。
- 这意味着：人今天签的字，明天重生成页面仍然有效；但只要任何一格证据变了（新运行、新 sha、新反证状态），指纹变，旧字自动作废。
- 反面教材（本项目自己踩过）：最初指纹覆盖了 `generatedAt`，导致每次重生成哈希都变、人刚审完的记录立刻「过期」，离线闭环永远合不上。修复方式不是改提示词，是把时间戳移出指纹。见 `tests/review.test.ts`「指纹只绑证据」。

---

## 5. 边界：这套提示词工程不承诺什么

- 不承诺模型不犯错；承诺的是**犯错会留下可指认的痕迹**（反证命中 / 哈希不符 / 身份缺口）。
- 不承诺覆盖所有游戏；当前判据与身份白名单来自对真实 `runs/` 的普查，新引擎接入要补 L0 协议与 L2 身份文件，而不是补一句提示词。
- 不承诺视觉结论可立项；无接地一律 `UNVERIFIED`，佐证不了不等于没问题。
- 不替人裁决美术、不替人合并补丁、不替人签字。这三件事在 L1/L5 被写成否定句，且有退出码兜底。