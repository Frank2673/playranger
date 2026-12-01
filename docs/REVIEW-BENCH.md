# 审查台（Review Bench）：一条缺陷的人机审查全链路

> 2026-11-12 · 命令：`review` · 实现：`packages/runner/src/review.ts` · 测试：`tests/review.test.ts`（18 条）
> 配套：[DASHBOARD.md](DASHBOARD.md)（语料级看板）、[PROMPT-CHAIN.md](PROMPT-CHAIN.md)（六层提示词契约）。

## 1. 它和看板不是同一个东西

看板回答「**整体怎么样**」：440 个运行、多少 pass、多少认不出身份。
审查台回答「**你凭什么这么说，我能不能一眼验**」：把**一条缺陷**拆成六个关卡，每关摆出证据格与反证，等人签字。

单位不同：看板的单位是一个数字；审查台的单位是**一条主张（claim）**。
数字可以平均、可以趋势；主张只能被证据支持或被证据推翻。把主张画成数字，就是橡皮图章的开始。

## 2. 两个轴，别混

每个关卡同时报两个独立的轴：

| 轴 | 取值 | 回答的问题 |
| --- | --- | --- |
| `verdict` | pass / fail / unknown | 这条主张成立吗？ |
| `confidence` | verified / partial / unverified | 支持它的证据够不够？ |

关键区分：**「确知没固化」= unknown + verified**（注册表读得到，答案确定是「否」）；
**「不知道」= unverified**（注册表读不到）。前者是状态，后者是缺口。混在一起，就会把「没查」画成「没问题」。

置信度**由证据算出**，不抄工具自己的状态字符串：步数没跑完、采样退化、反证没跑、观测没覆盖每个动作 → 一律 `partial`。

## 3. 六个关卡

| 关卡 | 主张 | 主要证据文件 |
| --- | --- | --- |
| G1 录制 | 这串动作确实触发了缺陷 | `case/result.json` 逐步断言；`l6/artifact.json` 逐步观测 |
| G2 重放 | 换一次运行还能复现 | `repro-replay/verdict.json` |
| G3 最小化 | 删到更短仍然复现 | `repro-minimize/result.json`（verifiedSame / verificationState） |
| G4 修复 | 只改这一处，原路径没坏 | `repair/verification.json` + `patch.diff` |
| G5 回归 | 改完之后原来好的还好 | 基线账本的同项目同检查面比较 |
| G6 固化 | 这条缺陷进了回归库 | `.playraanger-local/repro-registry.json` |

每关带三样东西：

1. **证据格**：`runId + file + field + value + sha256`。哈希等于文件真实 sha256，可一路点回原始产物。
2. **反证**：「什么会推翻它」，state ∈ `cleared / triggered / unchecked`。**unchecked ≠ 已排除**——没跑就写没跑。
3. **自己复跑**：一条拷进去就能跑的命令，且命令里的路径**必须盘上真实存在**；找不到就写「未提供」，不编一条跑不起来的命令。

## 4. 三个组件

- **回放对齐尺**：逐步并排「录制 stateHash / 重放 stateHash / 对齐」。位置偏移单独一列、**刻意置灰**：连续量会抖动，用它判分叉会制造假回归；它只上报，不裁决。
- **越界尺**：`originalProjectWritten / artOrMapChanged / protectedFilesUnchanged / replacementFiles / provenance / patchTargets`。直接回答「我不想做就不要硬改硬加」——工具碰没碰不该碰的，一屏看清。`provenance` 如实写 `deterministic-recipe (not AI)`，不暗示 AI 自主修复。
- **分母尺**：链与分母来自看板同一套 `buildLedger` 归集口径；认不出身份的运行单独报数，不悄悄算进来。基线契约/范围变了判不可比，不拿旧口径硬比。

## 5. 离线人机闭环（不联网、不起服务）

```
review --chain <reproId>            生成 index.html + review.json + review.sha256
  ↓ 浏览器打开（file:// 即可，CSP default-src 'none'）
人在每关选 采纳/驳回/需补证 + 指认一个证据格 + 写审查人（驳回必须写理由）
  ↓ 点「生成审查记录 JSON」→ 复制/存盘
review --chain <reproId> --record <record.json>
  ↓ 校验通过后回流，页面「已回流的人工裁决」渲染出签字表
```

三条硬约束（防橡皮图章）：

1. 裁决必须指认**该关证据表里真实存在的一格**（`REVIEW_BASIS_UNKNOWN`）；
2. 驳回必须写理由（`REVIEW_NOTE_REQUIRED`）；
3. 记录绑 `reviewSha256`＝**证据指纹**（只覆盖链/六关/对齐尺/越界尺/规则，不含生成时间）。证据任何一格变了，旧裁决自动失效（`REVIEW_RECORD_STALE`）。

一关一票（`REVIEW_DECISION_DUPLICATE`）；一条记录只绑一条链（`REVIEW_RECORD_WRONG_CHAIN`）；结构不符整份拒收（`REVIEW_RECORD_INVALID`）。

## 6. 用法

```powershell
npm run cli -- review --list --limit 500
npm run cli -- review --chain repro-bc0195faaa88 --limit 500
npm run cli -- review --chain repro-bc0195faaa88 --out runs/review-x/index.html
npm run cli -- review --chain repro-bc0195faaa88 --baseline runs/dashboard-xxx/ledger.json
npm run cli -- review --chain repro-bc0195faaa88 --record runs/review-x/record.json
```

退出码：任一关反证命中或 verdict=fail → 1。**反证命中不装绿**，等人裁决。

## 7. 实测快照（2026-11-11T18:16:13Z，链 repro-bc0195faaa88）

- 语料口径：collected **440** · 认不出身份 **258** · limit 500（与看板同源；语料在并行增长，**以当次账本为准**）。
- 六关：`record pass/partial · replay pass/verified · minimize pass/verified · repair unknown/unverified · regression unknown/unverified · promote pass/verified`。
- 对齐尺 6 步全 same，maxPositionDelta 0.04 m，采样退化 0 步。
- 回流 2 条人工裁决（record / replay 采纳），页面签字表已渲染。
- 退出码 1（record 关反证命中）。

### 审查台自己查出的两个真实缺口

1. **l6 观测缺口**：`artifact.json` 的 `actions` 有 6 个、`observations` 只有 5 步——`reset` 步被采样进了 `repro.json` 却没进 `observations`（l6.ts 的 reset 分支）。审查台把它报成「部分验证 + 反证命中」，而不是「通过」。执行器未改（该文件有并行改动），缺口如实留在账本里。
2. **repair 身份缺口**：语料里 200+ 个 repair 运行的 `verification.json / case.json` 都不带 reproId，归不到任何缺陷链。审查台写「语料里有 N 个 repair 运行，缺 reproId，归不到这条链——不猜」，并把「修复运行真的不存在，还是只是归不到这条链？」记为 unchecked。待执行器补写身份（见执行清单 D2 步骤 6 同类工作）。

> **2026-11-12 更新（缺口 2 已修，缺口 1 仍在）**：repair 执行器落盘时现在携带源包 `build_info.json` 与 `verification.json.reproId`（只认源包 `repro.json` 里真实合法的 id；读不到写 null，不猜、不从 episode 反推、旧产物不回写）。新 repair 运行因此可归项目/构建/缺陷链，审查台 G4 能拿到链上修复证据。实测与门禁证据见 [CONFIG-SPEC.md §8.1](CONFIG-SPEC.md)。l6 reset 观测缺口未动（该文件有并行改动）。

## 8. 验证三档

- **已验证**：`npm run check` 四步全 PASS（typecheck / test 含本套件 18 条 / build / promoted）；`review --list`、`review --chain`、`--record` 回流、四条拒收路径（STALE / WRONG_CHAIN / BASIS_UNKNOWN / NOTE_REQUIRED）均真实跑通；浏览器（file://）像素级截图确认首屏、对齐尺、越界尺、签字表、生成区渲染正常；页面内四条拒绝路径（空记录 / 驳回无理由 / 无审查人 / 无指认）与黄金路径均实测。
- **部分验证**：跨平台/多链批量审查未跑（只实测一条 promoted 链 + 合成夹具链）；`--baseline` 回归关在真实基线上的表现未在本轮实测（合成夹具覆盖无基线分支）。
- **未验证**：社区真实用户反馈（今明两天提交后才会有）；大语料（>500 运行）下 `--limit` 截断对链完整性的影响未压测。

## 9. 明确不做

- 不自动合并补丁（修复永远 `PATCH_VALIDATED_PENDING_REVIEW`）。
- 不替人裁决美术风格；不替人签字。
- 不联网、不起服务、不读 `.env`/凭据；页面 CSP `default-src 'none'`，无外链脚本/样式/图片。
- 不回写历史 `runs/`；历史目录一旦改写就不再是当时的证据。