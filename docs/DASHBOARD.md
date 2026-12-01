# PlayRaanger：静态看板（L0 → L1 → L2）

实现日期：2026-11-10；2026-11-11 升到账本 v2（运行身份 / 项目·构建过滤 / 基线比较，见 §6）。设计来源见 `DESIGN-2026-11-10-playtest-agent-product.md`、`RESEARCH-2026-11-10.md`；工具边界见 `PROJECT-BOUNDARIES.md`。

看板回答一个问题：**这轮试玩/测试的结果，凭什么可以被相信？**

它不负责「好看」，也不负责「讲故事」。它只做一件事：把 `runs/` 里已经落盘的产物，变成一张每个数字都能点开核对的账本。

## 1. 为什么不是「一张好看的图」

数据可视化最常见的三种失真，在这类工具里全都出现过：

1. **缺数据当 0**：没有覆盖率产物，图上画 0%，读者以为「测过、没过」。
2. **单点当趋势**：只跑过一次 p95 = 7ms，折线图画两个点，看起来像「在变好」。
3. **模型结论混进图表**：VLM 说「画面正常」，看板给一个绿色勾，证据链里什么都没有。

这三种都不是画错，是**在视图层产生了新事实**。所以本看板把职责切成三层，写死在代码里：

```
L0  runs/<id>/*.json         执行器写，看板只读
      ↓  （唯一允许计算的地方）
L1  runs/dashboard-<ts>/ledger.json    账本：所有数字、公式、样本、pedigree
      ↓  （只渲染，不做算术）
L2  runs/dashboard-<ts>/index.html     单文件、零后端、可离线发客户
```

- **L0 只由执行器写**：看板不修改、不补写任何 run 目录。
- **L1 可复算**：删掉 HTML 也能从 L0 重新生成同一本账；`ledger.sha256` 固定账本字节。
- **L2 不产生事实**：HTML 里内嵌的 JSON 就是 L1 原文，页面上的每个数字都来自它；改 HTML 不会改账本。

## 2. 反幻觉五条（在数据层执行，不靠自觉）

`DASHBOARD_RULES` 原样写进账本和页脚：

| # | 规则 | 代码里的执行方式 |
|---|------|------------------|
| 1 | 每个数字带 `runId` + 字段路径 + 产物 sha256 | 单点数字：`Metric.pedigree`，页面 `<details>` 点开即见来源；聚合数字：公式 + 样本集，样本里每个 run 在明细表都有证据哈希 |
| 2 | 缺数据写「未提供」，不写 0 | `fmtValue(null)` 输出 `未提供`；卡片指标为 `null` 时不上色、不参与聚合 |
| 3 | 样本不足以比较时不画趋势 | `Trend.comparable=false` + `reason`；渲染层没有 `<svg>` |
| 4 | 聚合必须给公式与样本集 | `Card.formula` + `Card.sample`（列出实际参与计算的 runId） |
| 5 | 模型输出不进图表 | 只读产物里显式的 `modelNote` / `modelSummary`，单列为「附注」并标 `模型观点，非证据` |

补充两条硬约束：

- **看板不重算判定**：`asset-truth` 的 `summary.*` 原样搬运（`formula` 写明「看板不重算、不改写」）；覆盖率只做 `visited / declared` 这种账本内可复算的除法。
- **证据哈希不符就降级**：见 §5。

## 3. 六个视图 + 总览

| 视图 | 数据源（字段） | 输出 | 真实边界 |
|------|----------------|------|----------|
| 覆盖率 | `coverage-*/report.json`：`space` / `actionTypes` / `interactables` / `traces` / `floors` | 空间 5.1%（3/59）、动作 33.3%（2/6）、交互 50%（1/2）、84 步 / 21 条轨迹 / 走完 0 条 | 分母来自人工范围文件；`floors` 未声明时只报数不判红 |
| 资产真值 | `asset-truth-*/ledger.json`：`summary` / `rows` / `contractSha256` | 对象 6、已接线 2、契约违反 3、无法验证 0、声明为占位 1 | `status=issues-found` → 卡片 `blocked`；「查不了」单列，不折算成通过 |
| 影响图 / TIA | `impact-*/report.json`：`graph` / `runtime` / `contracts` / `unresolved` | 运行期测试 1/41（2.4%）、图 65 文件/304 边、动态盲区 0、是否强制全量 | 只认静态 import；动态加载计入盲区，>0 时强制全量 |
| 缺陷漏斗 | `case-*` / `repro-replay-*` / `repro-minimize-*` / `.playraanger-local/repro-registry.json` | 发现 27 → 重放一致 18 → 最小化 1 → 固化 1 | 注册表缺失/不可读时「已固化」写 `null` 并注明原因，不写 0 |
| 性能趋势 | `perf-gate-*/perf.json`：`label` / `stats.p95Ms` | 按 `label`（机型+分辨率+场景）分组；**同一 label ≥2 个样本才画线** | 本机只有 1 个样本 → `comparable=false`，页面只写原因，不画图 |
| 增量看板 | `preflight-diff-*/diff.json`：新增/持续/消失 | `comparable=false` 时三个数全部置 `null`，原始计数只进备注 | 差集在不可比时不成立，不拿它当结论 |
| 总览 | 全部 `runs/*` 目录（看板自身产物除外） | 状态计数 + 按类型分布 + 逐个 run 的状态来源列 | `unknown` 表示「判不出」，不是「没问题」；`journal` 记 info，`freeze` 按 `manifest.ok` 判 pass/fail |

### 3.1 趋势闸门

`perfTrends` 以 `label` 分组，只有 `valid.length >= 2` 才置 `comparable=true` 并计算 `min` / `max`、渲染 SVG 折线。真实语料里只有一次 `l6-1794249005413 / ANGLE D3D11 / 1280x720` 的 p95 采样，因此：

```json
{ "id": "perf:l6-1794249005413 / ANGLE D3D11 / 1280x720",
  "comparable": false, "reason": "只有 1 个样本，不构成趋势", "min": null, "max": null }
```

这是**预期行为**：宁可页面上少一张图，也不让单点冒充满趋势。

### 3.2 状态判定不默认 pass

`summarizeRun` 对每种产物写明字段来源（`statusSource`），例如：

- `"glyph.json missing"` → `unknown`（缺产物不等于通过）；
- `"report.json status + space.*"` → coverage 的 pass/fail；
- `budget.json overBudget=true` → `fail`，摘要带出 `totalMib`。

页面「逐个运行」表有一列 **状态来源**，任何一行都能回答「这个 pass 是谁判的」。

## 4. 模型观点与证据分栏

只有在产物里**显式**存在 `modelNote` / `modelSummary` 时，账本才收集为 `annotations`，附上文件与 sha256，并强制标注 `模型观点，非证据`。

真实语料里 `visual-evidence.json` 的字段是 `version/source/capturedAt/viewport/frames/references`，没有模型字段，所以 `annotations` 为空——页面不编一段「AI 点评」。这不是缺功能，是遵守第 5 条。

## 5. 证据完整性（sidecar）

项目里已有约定：产物写出时同目录附 `<stem>.sha256`（如 `report.sha256`、`ledger.sha256`）。看板对**被卡片引用的每个文件**做一次校验：

- 有 sidecar 且匹配 → `checked=true, ok=true`；
- 有 sidecar 但不匹配 → `checked=true, ok=false`，**引用它的卡片降级为 `unknown`**，页面显示「证据校验失败」；
- 没有 sidecar → `checked=false`，页面写「未校验」——不把「没有校验」伪装成「校验通过」。

真实语料（2026-11-10 21:05 快照）：6 个被引用文件里 3 个有 sidecar（asset-truth / coverage / impact），全部匹配；perf / preflight-diff / visual 三个产物本身不带 sidecar，标为未校验。CLI 退出码只在 `total=0` 或 `integrity.failed>0` 时为 1。

> 哈希不是访问控制：sidecar 只能证明「文件没变」，不能证明「文件是真的」。

## 6. 运行身份、项目/构建过滤与基线比较（账本 v2，2026-11-11）

v1 账本把 `runs/` 里所有运行聚成一份总数。真实语料 420 个运行里混着 `grid-fixture` / `grid-maze` / `l6` / `regexrealm-webgl` / `demo` / `drill` 六个项目和十来个构建，「420 个运行」既不是 420 个客户也不是 420 个缺陷，更不能跨项目相加。v2 补三件事：**这个运行属于谁**、**只看某一个项目/构建**、**和上一轮比改了什么**。

### 6.1 身份只从产物字段读，读不到就是 `null`

`packages/runner/src/identity.ts` 不碰文件系统（Reader 由看板注入），因此可纯逻辑单测。三条纪律：不猜（没有 `build_info.json` / `repro.json` 就不编项目名，**不拿目录名顶替**）、不混（`buildHash` 只认 64 位十六进制，`commit` 只认 7–40 位十六进制）、可追（每个非空字段记 `文件:字段` 到 `sources`）。

字段清单来自 2026-11-11 对 420 个真实运行目录的普查，不是按 schema 想象：

| 运行类型 | 读的文件 | 真实拿到的身份 |
|----------|----------|----------------|
| `case` | `build_info.json` / `manifest.json` | `gameId` / `buildHash` / `commit` / `platform` |
| `l6` / `repro` | `repro.json`、`minimized.json` | `id` → `reproId`、`target.game`、`expected.ruleIds` |
| `repro-replay` | `verdict.json` | `reproId`（挂到同一条链） |
| `repro-minimize` | `result.json` | `sourceId` → `reproId`、`minimizedId` → `minimizedReproId` |
| `asset-truth` / `coverage` | `ledger.json` / `report.json` | `targetId`、`contractSha256`、`scopeSha256`（**分母身份**） |
| `determinism` / `tuning` | `report.json` / `matrix.json` | 顶层 `gameId` |
| `watch` | `watch.json` | 顶层 `projectId` |
| `freeze` | `manifest.json` | `gitRev` → `commit` |

普查同时查出两个**假身份**，已修：

1. `check/meta.json` 与 `freeze/manifest.json` 里的 `platform` 是 `win32-x64`，和 `node` / `cwd` 并列——那是**跑测试的宿主机**，不是被测构建的平台。它曾让 16 个运行聚成一个不存在的构建组。现在 `platform` 只认构建平台词表（协议的 `webgl|windows|weixin|editor`，加 repro matrix 真实写过的 `desktop`），宿主机标识一律丢弃；`tests/identity.test.ts` 用 `BuildInfoSchema.shape.platform.options` 守着词表不漂移。
2. `minimized.json` 的 `id` 是**最小化产物**的 id，不是源缺陷 id；记成 `minimizedReproId`，不覆盖 `reproId`。

`repair`（194 个，占语料 46%）的 `case.json` / `verification.json` **完全不记 gameId**——这是执行器的落盘缺口，看板这层不替它编一个项目名，如实计入「认不出身份」。修它属于下一周期 P0-2（见 `PLAN-CYCLE2-2026-11-11-to-17.md`）。

### 6.2 过滤是三态，不是布尔

```bash
npm run cli -- dashboard --project grid-fixture
npm run cli -- dashboard --build f12df1d8          # buildHash 前缀
npm run cli -- dashboard --build 63ccd866          # commit 前缀也行，大小写不敏感
```

| 判定 | 含义 | 计入 |
|------|------|------|
| `match` | 身份认出来了，且是要找的那个 | `corpus.collected` |
| `mismatch` | 身份认出来了，但不是要找的 | `corpus.filteredOut` |
| `unidentified` | **认不出身份，所以无法判断属不属于** | `corpus.unidentified` |

`unidentified` 既不悄悄算命中，也不悄悄算排除——单独报数，三个数加起来等于扫描总数，读者可以自己验算。`filteredOut` / `unidentified` 还是**全量事实**：到达 `--limit` 之后仍然继续数身份，只有 `collected` 受 limit 限制，否则「排除了多少个」会随 limit 变化。

### 6.3 构建分组与缺陷链

- **构建分组**：`projectId × buildHash × commit × platform × ruleVersion`。认不出身份的组标 `identified=false`、整行写「未提供」并排在最后——不并进任何项目，也不悄悄丢掉。排序用码位序而不是 `localeCompare`（区域排序会把符号排到字母前面，让缺证据的组看起来像第一个构建）。
- **缺陷链**：同一个 `reproId` 在 录制 → 重放 → 最小化 → 固化 之间贯通到哪一步（`reach`）。这张表说的是**证据链走到哪**，不是**缺陷修好了没**：重放判 `same` 恰恰意味着缺陷还在。注册表读不到时 `promoted` 写 `null`（未知）而不是 `false`；注册表里有、`runs/` 已被 `clean` 清理的缺陷以 `origin="registry"` 保留，并注明「不代表本轮重跑过」。

### 6.4 基线比较：口径不一致就不给结论

```bash
npm run cli -- dashboard --baseline runs/dashboard-<上一轮>/ledger.json
npm run cli -- dashboard --baseline runs/dashboard-<上一轮>      # 给目录也行，自动补 ledger.json
```

只比较**同一项目、同一检查面的最新一次判定**，六种结论：

| 结论 | 条件 |
|------|------|
| `regression` 回归 | pass → fail |
| `fixed` 修复 | fail → pass |
| `unchanged` 无变化 | 两侧同状态 |
| `not-run` 有一侧没跑 | 一侧语料里没有这个检查面——**不算修复，也不算回归** |
| `unverifiable` 判不出 | 有一侧状态是 `unknown` |
| `incomparable` 不可比 | 平台 / 规则版本 / `contractSha256` / `scopeSha256` 变了 |

两条硬约束，直接对着「改了一个问题、新问题又冒出来」这个真实痛点：

- **`repro-replay` / `repro-minimize` / `matrix` 不参与比较**。它们的 `pass` 表示「复现成功 / 结果稳定」，反过来不代表缺陷已修复；收进来会把「复现不出来了」读成「修好了」。进 `BASELINE_SURFACES` 的判据只有一条：这一类的 `pass` 意味着「被检查的性质成立」。
- **分母变了就不许报修复**。覆盖率范围哈希（`scopeSha256`）或资产契约哈希（`contractSha256`）变了，说明判定标准换了一套，一律 `incomparable`。构建变了仍然比较（发版回归正是要看这个），只标 `buildChanged=true`；两侧都没有构建身份时 `buildChanged` 写 `null`（未知），不猜成 `false`。

基线账本必须是 v2：`version` 不是 `"2"` 直接 `DASHBOARD_BASELINE_OUTDATED`；不是本工具账本则 `DASHBOARD_BASELINE_INVALID`——不拿旧口径硬比。

## 7. 命令与产物

```bash
npm run cli -- dashboard --limit 500
npm run cli -- dashboard --out reports/dashboard.html   # 账本写到同目录
npm run cli -- dashboard --json                          # 只输出 JSON
npm run cli -- dashboard --project <id> --build <hash|commit前缀>
npm run cli -- dashboard --baseline runs/dashboard-<上一轮>
```

```
runs/dashboard-<ts>/
  index.html       # L2，单文件，CSP default-src 'none'，无外部脚本/样式/字体
  ledger.json      # L1，账本 v2（rules / corpus / filters / builds / defects / baseline / cards / funnel / trends / annotations / integrity / runs）
  ledger.sha256    # 账本字节的 sha256
```

- `--limit` 必须在 1..5000：超限直接 `DASHBOARD_LIMIT_INVALID`，不静默截断后照常报数。
- 页面顶部写明扫描数、收集数、`limit`、过滤条件与三个身份计数；超出部分**不计入任何数字**。
- 退出码：`0` = 正常；`1` = 空语料 / 证据校验失败 / **基线比出回归** / 参数非法。

## 8. 真实实测（2026-11-10）

命令：`npm run cli -- dashboard --limit 500`，2026-11-10 21:22 快照：391 个 run 目录（另有 9 个看板自身产物被忽略，不回流进账本）。

| 项 | 结果 |
|----|------|
| 运行计数 | pass 72 / fail 85 / unknown 10 / info 224 |
| 覆盖率卡 | `ok`，空间 5.1%（3/59）、动作 33.3%、交互 50%、84 步 |
| 资产真值卡 | `blocked`，6 对象 / 3 契约违反 / 3 高危 |
| 影响图卡 | `ok`，改 `scene.ts` 命中 1/41 运行期测试（2.4%） |
| 增量卡 | `attention`，新增 1 / 持续 5 / 消失 0 |
| 漏斗 | 27 → 18 → 1 → 1 |
| 趋势 | 1 个 label、1 个样本 → `comparable=false`，不画 SVG |
| 模型附注 | 0 条（产物没有模型字段，看板不编） |
| 证据校验 | 检查 3 / 失败 0 / 无 sidecar 3 |
| 未识别类型 | 3 个（`memory-drill` / `memory-demo` / `g3-variants` 历史演示目录），标 `other` + `unknown`，不冒充通过 |
| 看板自身 | 输出目录不参与计数；`corpus.ignored` 如实记 9 |
| 计数会变 | 每跑一次 `npm run check` 会新增 `asset-truth` / `repair` 运行目录；数字随语料增长，读时以账本为准 |

浏览器侧只做了 DOM 级核验（`<script src>` 0 个、`<link href>` 0 个、内嵌账本可解析、控制台 0 条消息、无 `<svg>`）；本机 in-app 浏览器无可见视口，**像素级渲染未截图验证**。

## 9. 真实实测（2026-11-11，账本 v2）

同一台机器、同一份 `runs/`，语料已增长到 420 个运行（16 个看板自身产物被忽略）。

| 项 | 结果 |
|----|------|
| 运行计数 | pass 72 / fail 99 / unknown 11 / info 238（`total=420`） |
| 认不出身份 | 249 个（`repair` 194 + `check` 14 + `l6` 缺 `repro.json` 的 12 + `asset-closure` 7 + `journal` 6 + 其余） |
| 构建分组 | 26 组；`grid-fixture` 按 commit 分成 10 组，另有 `grid-maze` / `l6` / `regexrealm-webgl` / `demo` / `drill` |
| 缺陷链 | 20 条，已固化 1 条（`repro-bc0195faaa88`，game `l6`、webgl、6 步） |
| `--project grid-fixture` | collected 98 + filteredOut 32 + unidentified 290 = 420（三个数自己验算得回总数） |
| `--baseline` 上一轮账本 | 回归 0 / 修复 0 / 无变化 5 / 不可比 0 / 有一侧没跑 0 / 判不出 0；退出码 0 |
| 修假身份前后 | `unidentified` 261 → 249：4 个 `determinism` + 2 个 `tuning` + 4 个 `watch` 拿到顶层 `gameId`/`projectId`，2 个 `freeze` 拿到 `gitRev`；同时 `win32-x64` 那个假构建组（16 个运行）消失 |
| 证据校验 | 检查 3 / 失败 0 |

`npm run check` 4/4 PASS（typecheck 5.7s / test 31.7s / build 8.4s / promoted 1.8s）；`tests/identity.test.ts` 19 个 + `tests/dashboard.test.ts` 33 个全通过。

**上表数字会漂，这是设计如此**：同日 02:22–02:24 复测同一命令得到 `total=424`（pass 72 / fail 101 / unknown 11 / info 240）、`unidentified=251`、`ignored=17`、构建分组仍 26 组、缺陷链仍 20 条；`--project grid-fixture` 复测为 collected 100 + filteredOut 32 + unidentified 292 = **424**（三态等式仍自证）；`--baseline runs/dashboard-1794334946929` 复测为 回归 0 / 修复 0 / 无变化 5 / 不可比 0 / 有一侧没跑 0 / 判不出 0，退出码 0。差额来自并发写入的新 `asset-truth` / `repair` 运行与看板自身产物。**任何"全绿/全量"都是某个时点的快照**，读的时候以当次账本为准，别把两次数字混着引用。

**v2 页面的 DOM 级核验（2026-11-11 02:24，对 `runs/dashboard-1794334946929/index.html` 实测）**：697,715 字节；`<script src>` 0 个、`<link href>` 0 个、CSS 里远程 `url()` 0 个、`<svg>` 0 个（趋势不可比，按规则不画）；CSP `default-src 'none'` 在；内嵌 `<script id="ledger" type="application/json">` 可解析且 `version=2`、`runs` 424 行；八个章节标题（基线对比 / 构建分组 / 缺陷链 / 认不出身份 / 未提供 / 运行明细 / 证据完整性 / 按类型）全部命中；`<span class="na">未提供</span>` 106 处；项目筛选 `<select id="p">` 在。**仍未做像素级目视**（原因见 §8 末）。

**未验证**：v2 页面的**像素级渲染**仍未截图（本机 in-app 浏览器无可见视口，`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`，见 §8 末）。新增的基线对比表、构建分组表、缺陷链表目前只到两层：单测里的 HTML 字符串断言（包含「基线对比」「回归」「grid-fixture/coverage」等），加上上面那段 DOM 级核验。**排版好不好看、表格会不会溢出，没人用眼睛看过**——这一条别写成「已验证」。

## 10. 明确不做

- 不起服务、不联网、不读 `runs/` 之外的任何文件（`--baseline` 也只读用户显式给出的账本路径）；
- 不自动刷新；页面内的 id / 状态 / 项目筛选是纯前端过滤既有行，不产生新事实；
- 不生成模型点评、不做「AI 总结」；
- 不重算 `asset-truth` / `impact` / `coverage` 的判定，只搬运并给出来源；
- 不修改任何验收规则，不裁决美术风格；
- 不替认不出身份的运行编项目名——宁可如实报 251 个「认不出身份 / 未提供」。
