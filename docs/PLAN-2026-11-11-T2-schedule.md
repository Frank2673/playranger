# PlayRanger T2 日程（2026-11-11 起，40 个工作日）

> 对应设计：`docs/DESIGN-2026-11-10-vertical-deepening.md`
> **口径三条（先读）**
> 1. **已实测**：本文出现的每个数字都注明采集时间与命令，可复跑（见 §6）。
> 2. **待实测**：日程表里的"当日测点"是**当天必须跑出来的数**，写在这里的是**要测什么**，不是预测值。
> 3. **不写百分比**：本文不含"提升 300%"这类无基线数字。所有"提升"在交付日以"同一任务的 before/after 实测耗时"回填。

---

## 1. 当前真实底座（2026-11-10 实测）

| 指标 | 实测值 | 采集方式 |
|---|---|---|
| `npm run check`（typecheck→test→build） | **39.4s**（tsc 6.6 / test 21.5 / build 9.1） | `npm run check`，本机 2026-11-10 |
| 测试规模 | **27 文件 / 142 项**，20.28s | `npm test`（vitest） |
| `npm run cli -- demo`（探索→证据→回放→受限修复） | **3.81s**（进程内 elapsedMs **1449**） | 计时 + artifact |
| `npm run cli -- list` | **0.49s** | 计时 |
| `runs/` 产物目录 | **142 个** | 目录计数 |
| 源码规模 | **78 个 .ts / 6,752 行**（packages+apps+tests） | 行数统计 |
| L6 真实 WebGL 跑（历史产物 `runs/l6-1794230044780`） | `success=true/trap=true`、console **95**（error 2 / warning 7）、p50/p95 **6.0/7.0ms**、240 帧 0 stalls | artifact.json |

**注意一个命名坑**：`preflight.ts` 已存在，但它是**模型服务**（SGLang 端点）预检，**不是资产/构建预检**。T2.2 要新建的是 `preflight-assets.ts` 一族，命令名必须区分（`preflight` 保留给模型，新命令叫 `preflight-assets`）。

---

## 2. 已有 vs 缺口（决定每天改什么，避免重做）

| 能力 | 现有模块（实测存在） | 缺口（T2 要补的） |
|---|---|---|
| 状态断言 | `oracle.ts`（8 组跨适配器不变量） | 断言来源仍是手写；缺"从信号生成断言" |
| 回放 | `replay.ts`（固定动作序列） | **无最小化、无状态快照二分、无"从日志生成复现"** |
| 确定性 | `determinism.ts`（内容摘要/字节/泄漏） | 只覆盖自研 grid 游戏，未推广为通用门 |
| 证据包 | `artifact.ts`（0.1/0.2 判别联合）、`report.ts`（四节） | "未知"段非空未机器校验；无 claim/置信度 |
| 巡检与基线 | `patrol.ts`（plan/run/compare） | 只覆盖"项目巡检"，未接资产/配置 preflight |
| 文档记忆 | `document-vault.ts`（snapshot/history/**restore-copy**） | **无自动触发、无 undo、无 watch 误删提醒、无 gc、无 3-way diff**；恢复是"导出副本"不覆盖 |
| 视觉 | `visual-evidence.ts`、`visual-review.ts`、`vision.ts`（`inspectOverflow`） | 无字形覆盖、无伪本地化、无对比度语义、无 VLM 实时解释 |
| 变更守卫 | `change-guard.ts`（before/after 回归对比） | 只用于补丁审阅，未接 CI 门 |
| 冷启动性能 | `perf.ts`（CLI 冷启动门） | **不是游戏帧时间/内存**；无 soak、无资源归因 |
| 修复候选 | `repair.ts`（隔离目录、PENDING_REVIEW） | 无多候选并行 + 风险排序 |
| 桌宠 | 无 | 全缺 |
| 反幻觉 | 局部（blocked/unverified/bounded） | 无统一 claim schema、无四级标签、无强制拒答 |

---

## 3. 改动面总览（"在原工程上具体改了什么"）

**只修改，不新建**（12 个）：`cli.ts`、`usage.ts`、`artifact.ts`、`replay.ts`、`report.ts`、`check.ts`、`l6.ts`、`webgl-adapter.ts`、`document-vault.ts`、`patrol.ts`、`freeze.ts`、`explain.ts`
**新建**（按依赖序）：`repro.ts` → `minimize.ts` → `ingest.ts` → `preflight-assets.ts` / `preflight-rules.ts` / `preflight-budget.ts` → `guard.ts` → `perf-gate.ts` / `soak.ts` → `glyph-check.ts` / `pseudo-locale.ts` → `save-migration.ts` / `invariants.ts` → `claims.ts` → `watch.ts` / `buddy/`
**不动**：`oracle.ts` 的 8 组不变量语义、`errors.ts` 的 62 码、`paths.ts` 的越界语义、`config.ts` 的 zod 严格性（只许增量，不许放宽）。

---

## 4. 日程表（D1–D40）

> 每天四问：**做什么 / 改或建哪个文件 / 新功能 / 当日测点（必须跑出数）**
> 日期按 2026-11-11 起的工作日；遇节假日顺延。每个 D 结束必须有可跑的 `npm test` 绿。

### W1（11-11 ~ 11-17）：T2.1 复现闭环 · 记录与重放

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D1 | 11-11 三 | 定 Repro 数据契约（actions/seed/timestep/stateHashes/consoleTimeline） | 新建 `repro.ts`（zod schema）、`docs/CONTRACT-repro.md` | 一份可校验的复现记录格式 | schema 正反例各 5 条过/拒；新增测试条数 |
| D2 | 11-12 四 | 浏览器侧逐帧记录状态哈希 | 改 `webgl-adapter.ts`、`l6.ts` | `l6 --record` 产出 `repro.json` | 同一 URL 连跑 2 次：动作序列一致率、种子一致率（目标 100%，实测填） |
| D3 | 11-13 五 | 用 repro 驱动回放（不依赖 case 目录） | 改 `replay.ts`、`cli.ts`（注册 `repro replay`） | 任意 repro 可直接重放 | 3 次重放成功率；单次耗时 |
| D4 | 11-16 一 | 状态哈希规范化（剔时间戳、浮点容差） | 改 `webgl-adapter.ts`、复用 `determinism.ts` | 跨次可比的状态指纹 | 人为改 1 个参数 → 首个分叉 tick 定位准确率 |
| D5 | 11-17 二 | 差分最小化 v0（删动作） | 新建 `minimize.ts` | 动作序列自动收缩 | 3 条历史缺陷：最小化前后动作数比、耗时 |

### W2（11-18 ~ 11-24）：T2.1 复现闭环 · 最小化与固化

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D6 | 11-18 三 | 最小化 v1（缩短等待/降频 + 候选优先序） | 改 `minimize.ts`、`repro.ts` | 更小的复现（时间维度） | 最小化后总时长比；仍能复现的比例 |
| D7 | 11-19 四 | 复现 → 永久回归用例 | 改 `artifact.ts`（case 加 `repro` 块）、`runs-index.ts`（kind） | `repro promote <id>` | 固化用例数；进入 `check` 后可跑通数 |
| D8 | 11-20 五 | 日志/录像摄入（Scout 最小版） | 新建 `ingest.ts` | `ingest <artifact\|log>` → `signal.json` | 用 l6 的 95 条 console 摄入：事件数、压缩比 |
| D9 | 11-23 一 | 信号 → 候选断言/候选动作 | 改 `ingest.ts`、`oracle.ts`（只加生成器，不改既有不变量） | 从真实信号生成候选用例 | 3 条真实信号 → 生成候选用例数、人工判定可用数 |
| D10 | 11-24 二 | 端到端闭环 + 报告段 | 改 `report.ts`（复现段） | 「日志 → 最小复现 → 用例 → 报告」一条链 | **端到端耗时**（日志到最小复现）；对照实验：人工复现 3 条缺陷的计时 vs 工具计时 |

### W3（11-25 ~ 12-01）：T2.2 资产/构建 Preflight

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D11 | 11-25 三 | 引用闭包扫描（GUID/路径断链、缺失 clip/font/材质） | 新建 `preflight-assets.ts` | 只读扫描，不改项目 | 在 RegexRealm 上跑：问题数；与已知 3 类事故对照命中 |
| D12 | 11-26 四 | 规则即数据：配置不变量包 v1 | 新建 `preflight-rules.ts` + `preflight-rules/*.json` | tag/layer/物理矩阵/剥离保留项可配 | 回放 10 个历史事故：拦截数、误报数 |
| D13 | 11-27 五 | 预算预测（贴图尺寸×压缩、模型顶点） | 新建 `preflight-budget.ts` | 预测包体增量 | 用 4×2048² 案例：预测 vs 实测 21.1MB 的误差 |
| D14 | 11-30 一 | 与基线 diff，只报增量 | 新建 `preflight-diff.ts`（复用 `patrol.ts` compare） | 二次运行噪音归零 | 同仓库连跑 2 次：第二次新增条目数（期望 0） |
| D15 | 12-01 二 | 命令接线 + 60s 门 | 改 `cli.ts`、`usage.ts` | `preflight-assets` 可独立跑/进 CI | 单次耗时（目标 ≤60s，实测填）；退出码语义 |

### W4（12-02 ~ 12-08）：T2.3 记忆增量（P7）

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D16 | 12-02 三 | 自动快照触发（run/check/freeze 前后） | 改 `document-vault.ts`、`paths.ts` | 无需用户理解 Git 也能留档 | 一次 check 产生快照数、体积增量 |
| D17 | 12-03 四 | `undo` 与 `diff`（文本 3-way，二进制只报变） | 改 `cli.ts`、`document-vault.ts` | 误操作一键回滚 | 删除文件 → undo → **sha256 一致**；耗时 |
| D18 | 12-04 五 | `watch`：删除/覆盖即时提醒 | 新建 `watch.ts`（debounce 5s → journal） | 误删 5 秒内感知（Buddy 数据源） | 删除 → 提醒延迟（秒）；漏报/误报 |
| D19 | 12-07 一 | 去重/压缩/保留策略 | 改 `document-vault.ts` | 体积可控 | 142 runs 仓库的快照增量（MB）；gc 后回收量 |
| D20 | 12-08 二 | 误删演练 + 文档 | 改 `docs/TROUBLESHOOTING.md` | 可复现的恢复流程 | 3 次演练：成功率、平均恢复耗时 |

### W5（12-09 ~ 12-15）：T2.4 跨端矩阵

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D21 | 12-09 三 | 适配器抽象（一份脚本多端执行） | 新建 `platforms/webgl.ts`（从 `webgl-adapter.ts` 抽出，保留兼容导出） | 平台无关的脚本层 | 同一脚本两端跑通数 |
| D22 | 12-10 四 | 桌面端适配器（进程启动 + 输入注入 + 截图） | 新建 `platforms/desktop.ts` | PC 端可被同一脚本驱动 | 同脚本 PC 端成功率；单次启动耗时 |
| D23 | 12-11 五 | 结构断言（可见性/层级/几何） | 新建 `assert-structural.ts`、改 `vision.ts` | 不靠像素 diff 的稳定断言 | 20 帧人工标注对照：误报率 |
| D24 | 12-14 一 | 跨端差异报告 | 改 `report.ts` | 差异清单（谁不同/差在哪/可能原因） | 差异可解释率（人工判定） |
| D25 | 12-15 二 | flaky 隔离与重试策略 | 新建 `guard.ts`、改 `check.ts` | 3 连败隔离 / 2 连通过解除 | 注入 flaky 用例：隔离生效时间、误隔离数 |

### W6（12-16 ~ 12-22）：T2.5 性能与内存守门

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D26 | 12-16 三 | 帧时间分位门（p50/p95/stalls） | 新建 `perf-gate.ts`、改 `l6.ts` | 游戏侧性能门（区别于 `perf.ts` 冷启动） | 33.3ms 阈值下 PASS/FAIL 正确性；单次耗时 |
| D27 | 12-17 四 | soak 与内存斜率（10/30 分钟） | 新建 `soak.ts` | 泄漏 vs 峰值可分 | 注入泄漏的检出率；10 分钟成本 |
| D28 | 12-18 五 | 资源归因（draw/材质/贴图） | 改 `perf-gate.ts` | "超预算 → 具体资源" | 归因准确率（对照 profiler 人工结论） |
| D29 | 12-21 一 | PR 级门与基线 | 改 `check.ts`、`patrol.ts` | 每次提交可跑的性能回归 | 门耗时；基线漂移误报数 |
| D30 | 12-22 二 | 文档回填 + 示例 | 改 `docs/`、`examples/` | 可复制的接入样例 | 文档命令可执行率（docs:check） |

### W7（12-23 ~ 12-29）：T2.6 视觉/本地化 + 数据

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D31 | 12-23 三 | 字形覆盖清单（构建期 charset 对照） | 新建 `glyph-check.ts` | 不信运行时 `HasCharacter` 的缺字检测 | 对 RegexRealm 子集复核：missing 数（应=0）与 unique_cjk 计数 |
| D32 | 12-24 四 | 伪本地化（+35% / 长词 / RTL） | 新建 `pseudo-locale.ts` | 上线前溢出体检 | 溢出检出数；误报数 |
| D33 | 12-25 五 | 对比度语义（面色 ΔL* / 文本 CR） | 改 `vision.ts` | 可读性门 | 与人工判定一致率 |
| D34 | 12-28 一 | 存档迁移矩阵 | 新建 `save-migration.ts` | 老档 → 新档逐版本验证 | 覆盖档位数；迁移成功率 |
| D35 | 12-29 二 | 数值不变量（概率和/保底/收支） | 新建 `invariants.ts` | 内容配置的数值体检 | 注入 3 个错误配置：检出数与误报数 |

### W8（12-30 ~ 01-06）：反幻觉 + 桌宠 + 发布

| D | 日期 | 做什么 | 文件 | 新功能 | 当日测点 |
|---|---|---|---|---|---|
| D36 | 12-30 三 | claim schema + 四级标签 + 拒答 | 新建 `claims.ts`、改 `report.ts` | 结论必须带证据与置信度 | 注入 5 条假结论：全部标 `UNVERIFIED` |
| D37 | 12-31 四 | 报告"未知"段机器校验 + 引用 | 改 `artifact.ts`、`explain.ts` | 空"未知"段即不合格 | CONFIRMED/PARTIAL/CONFLICT/UNVERIFIED 计数正确性 |
| D38 | 01-04 一 | Buddy v0（状态体，读 journal） | 新建 `buddy/`（托盘/悬浮窗） | 长任务可视、红了先给人话 | 状态刷新延迟（秒）；红时首句正确率 |
| D39 | 01-05 二 | 全量回归 + 冻结 | 改 `freeze.ts` | 一条命令冻结全部证据 | `check` 全链耗时；冻结字段完整率 |
| D40 | 01-06 三 | v0.2.0 发布 + 实测报告 | 改 `package.json`、`CHANGELOG.md`、`docs/VERIFICATION-*` | 可安装、可复跑 | 安装 → `demo` 全链耗时；`npm pack` 体积 |

---

## 5. 效率与产能的度量协议（不用百分比）

### 5.1 三类指标，只有一种写法

| 族 | 定义 | 写法（唯一允许） |
|---|---|---|
| **T 耗时** | 同一任务的动作耗时 | `before X → after Y`（同机、同数据、同命令） |
| **C 覆盖/检出** | 已知问题集合里被命中的比例 | `命中 N/M`（M 是固定集合，不随实现变） |
| **Q 可信度** | 结论被标错的次数 | `误报 N / 总判定 M` |

**禁止写法**：「提升 300%」「效率翻倍」「至少节省一半」。因为没有基线就无法复核，属于虚假预期。

### 5.2 三个固定对照集（跨天复用，保证可比）

| 对照集 | 内容 | 用途 |
|---|---|---|
| **S1 三条已知缺陷** | ① 关卡根被画布驱动到屏幕坐标（重开后相机丢失）② 1400fps 批处理下的物理穿透 ③ 音频 clip 未加载就取长度 | C1 复现闭环的 before/after |
| **S2 十个历史事故** | link.xml 剥离、tags 空表、4×2048² 贴图、FBX 材质开关不落地、字体缺 11 字、行高 76 装 54 号字、白字压金底 CR 1.16、TextMesh 未赋值、AssetBundle 误拷 StreamingAssets、LevelProps 被并行覆盖丢改动 | C2/C5 的检出率与误报 |
| **S3 二十帧人工标注** | 20 张真实截图，人工标"可读/不可读 + 原因" | C5 视觉的误报率 |

### 5.3 产能的口径（可算给主创看）

产能 = **单位时间里完成的"可验收动作"数量**，不是"代码行数"。

日程里每天必须产出至少一个可执行动作，例如：
- D2：`l6 --record` 一条命令产出 repro（替代"手动记步骤 + 录屏 + 写文档"）；
- D7：`repro promote` 一条命令把复现变成永久用例（替代"再找 QA 复测一遍"）；
- D15：`preflight-assets` 一条命令 60 秒内给结论（替代"构建失败 → 翻日志 → 猜"）。

**报表示例（交付日填）**：

| 动作 | before（实测） | after（实测） | 备注 |
|---|---|---|---|
| 从一份日志到最小复现 | 待测（人工计时，S1） | 待测 | 同机同数据 |
| 构建前发现资产断链 | 待测（一次构建 94s + 定位） | 待测 | 定位到文件行 |
| 误删文档恢复 | 待测（现状：只能回收站/备份） | 待测 | sha256 一致 |
| 三端跑同一脚本 | 待测（人工三遍） | 待测 | 同脚本 |

---

## 6. 已实测基线（可复跑）

| 项目 | 值 | 复跑命令（仓库根） |
|---|---|---|
| check 全链 | 39.4s（6.6 / 21.5 / 9.1） | `npm run check` |
| 测试规模 | 27 文件 / 142 项，20.28s | `npm test` |
| demo | 3.81s（内部 1449ms） | `npm run cli -- demo` |
| list | 0.49s | `npm run cli -- list` |
| runs 数量 | 142 | `(Get-ChildItem runs -Directory).Count` |
| L6 浏览器跑 | success/trap=true；console 95；p50/p95 6/7ms | `npm run cli -- l6 --url http://127.0.0.1:8170/` |
| 外部同类项目（RegexRealm）全量 55 门 | 1576s，46/55 ≤30s | 该项目 `verify_all.ps1`（历史日志 `census_20261109_0208`） |

> 说明：最后一行是**另一个仓库**的历史实测，用来说明"全量门很贵、所以 Preflight 必须做秒级子集"，不作为 PlayRanger 的指标。

---

## 7. 不承诺与风险

**五条不承诺**：
1. 不承诺"发现你们项目 X% 的 bug"——没有分母。
2. 不承诺"零误报"——只承诺误报可解释、可关闭。
3. 不承诺跨机器结果一致（PlayRanger 的确定性只覆盖同构建/同 Node/同策略）。
4. 不承诺自动修复——补丁永远 `PENDING_REVIEW`。
5. 不承诺 40 天内做出主机认证——只做清单引擎，主机侧留合作。

**四个已知风险（现在就写清）**：
1. **命名冲突**：`preflight` 已被模型预检占用，新命令必须叫 `preflight-assets`，否则用户会误用。
2. **跨仓扫描**：Preflight 要读 Unity 项目（`.meta`/`ProjectSettings`），与"只操作本仓"的既有安全边界冲突 → 需显式 `--project-root` + 只读 + 拒绝符号链接逃逸。
3. **Playwright 依赖**：矩阵与 L6 需要浏览器；缺包必须走 `PLAYWRIGHT_NOT_INSTALLED` 具名错误，不得静默跳过。
4. **桌面端驱动**：输入注入在不同 DPI/多屏下不稳，D22 若实测成功率 <80%，就降级为"仅截图 + 只读巡检"，不硬撑。

---

## 8. 八周结束时的验收（全部待实测，交付日回填）

| # | 判据 | 目标 | 实测 |
|---|---|---|---|
| 1 | S1 三条缺陷：工具复现成功率 | ≥ 2/3 | 待测 |
| 2 | S1 最小化后动作数 | ≤ 原 1/3 | 待测 |
| 3 | S2 十事故：Preflight 60s 内命中 | ≥ 8/10 | 待测 |
| 4 | Preflight 单次耗时 | ≤ 60s | 待测 |
| 5 | 误删恢复 | sha256 一致 + ≤ 30s | 待测 |
| 6 | 同脚本双端（WebGL+PC）跑通 | 2/2 | 待测 |
| 7 | S3 二十帧视觉误报 | ≤ 2/20 | 待测 |
| 8 | 注入 5 条假结论被标 UNVERIFIED | 5/5 | 待测 |

**如果 1、3、5 任一未达标**：不发布 v0.2.0，先补该条 —— 因为它们是"敢付费"的三根柱子（能复现、能提前拦、能救回）。

---

## 9. D1 实测记录（实际执行 2026-11-10 00:20–00:45，比计划提前 1 天）

| 项 | 实测值 |
|---|---|
| 新增 `packages/runner/src/repro.ts` | 8,287 B |
| 新增 `tests/repro.test.ts` | 7,322 B / **25 项**，21ms 全过 |
| 新增 `docs/CONTRACT-repro.md` | 5,807 B（字段表 + 安全策略 + 正反例） |
| 修改 `packages/runner/src/errors.ts` | **+3 行**（`REPRO_INVALID` / `REPRO_LEAK_PATH` 登记，防漂移测试要求） |
| `npm run check` | **33.5s** DONE PASS（tsc 4.8 / test 18.5 / build 8.5） |
| 全量测试 | **167 项 / 28 文件 / 17.32s** 全过（142 → +25） |
| `npm run docs:check` | DONE PASS（24 份文档） |

**25 条用例的覆盖**：正例 10（最小记录、ui+webgl 回环、键序无关、id 不入身份、改动作换摘要、三段连续 index、buildHash 可空、outcome 与证据包值集一致、stateHash 16 位、草稿严格）；反例 15（版本错、空 steps、index 跳号、超 maxSteps、绝对路径、含 `..`、notes 带盘符、多余字段、草稿自带 id、webgl 缺 url、外网 url、非 webgl 带 url、ui type 大写、grid 缺 expectedStateId、stateHash 非十六进制、timestepMs=0）。

**一个真实现象（非本次改动引入，如实记录）**：首次全量 check 出现 `tests/tuning.test.ts` 10s 超时（wall 91.6s）；隔离重跑 **221ms 通过**；二次全量 **33.5s 全绿**。判断为该用例在并发负载下的 flake 风险 → 建议并入 D39 处理（显式 timeout 或标 serial），**不放宽断言、不改产品**。

**并发警告（影响后续两天）**：执行期间检测到并行会话正在写 `cli.ts`(00:33) / `usage.ts` / `patrol.ts`(00:24) / `document-vault.ts`(00:33) / README / docs，因此 D1 **只新增独立文件 + 在 errors.ts 增两行登记**；**未触碰** `cli.ts` / `usage.ts` / `artifact.ts`。D3/D7 需要注册命令，必须等该并行线收口（否则会互相覆盖）。

---

## 10. D2 实测记录（2026-11-10 01:0x–01:2x）

> 执行口径按 `docs/LEARN-2026-11-10-cross-review.md` 的 R1–R6 修订；对方那条线已收口。

| 项 | 实测值 |
|---|---|
| 改动 | `repro.ts`（+`PASSED` 结局、+`draftDigest`、+`draftFromUiRun`、`ticks` 上限 600→3600、目标/动作 id 字符集补 `*` `+`）；`webgl-adapter.ts`（+`DEFAULT_VIEWPORT` 单一事实源）；`l6.ts`（逐步入档 + 写 `repro.json` + 报告新增 Repro 段） |
| 用例 | `tests/repro.test.ts` **30 项**全过（D1 25 + D2 5） |
| `npm run check` | **27.8s DONE PASS**（tsc 4.9 / test 16.0 / build 5.5），**172 项** |
| 真实 L6 | **27.7s**，`success=true / trap=true / p95=7ms / consoleErrors=2 / pageErrors=0` |
| 产出 | `runs/l6-*/repro.json`：`id=repro-13006524a082`、`outcome=PASSED`、`steps=6`、`platform=webgl`、`ruleIds=l6.sequence_valid,l6.decoy_trap` |

**被真实数据纠正的两个契约错误**：`ticks` 600→3600（L6 用 900）；字符集补 `*`/`+`（诱饵名 `Token_S1_decoy_*`、`Token_S3_decoy_+`）。

**结论边界**：只证明"一次真实浏览器运行能产出结构合法、逐步可对账的复现记录"；**不证明**能在另一构建重放（D3 判据）。

---

## 11. D3 实测记录（2026-11-10 01:5x–02:2x）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/repro-replay.ts`（`judgeReplay` 纯判定 + `runReproReplay` 浏览器执行 + 就绪探针 + 分叉取证）；`tests/repro-replay.test.ts`（7 项） |
| 修改 | `repro.ts`（`prepareMs`、`observationDigest`/`projectObservation`/`stableObservation`、R6 参数白名单）；`webgl-adapter.ts`（`open(url, viewport)`）；`l6.ts`（稳定态采样 + `prepareMs: 9000`）；`cli.ts`（`repro replay`）；`usage.ts`（命令表）；`errors.ts`（`EXPLICIT_REPRO_REQUIRED`） |
| 全量 check | **34.8s DONE PASS**（tsc 6.1 / test 19.6 / build 7.3），**186 项 / 29 文件** |
| 真实链路 | `l6` 录制（~28s）→ `repro replay`（~60s），产出 `runs/repro-replay-*/{verdict.json,report.md}` |
| 判定结果 | **`introduced`，`matched 4/6`，分叉点随轮次后移（第 1→2→3 步）** |

**判定未达标，如实记录**：`matched 4/6` 意味着"同构建逐步全一致"这条判据**没有**达成。已排除的口径问题（都改过并用真实运行验证过）：

1. 帧号/性能窗口入哈希 → 剔除后仍有分叉；
2. 玩家坐标分米级抖动 → 量化到 1 米后仍有分叉；
3. 重放侧多等一次 `waitMs` 造成采样点后移 → 改成结算即刻采样，仍分叉；
4. 冷启动未就绪 → 加"玩家落地 + 可用动作非空"探针（实测 `readyMs` 仅 7–12ms，说明该信号在加载早期就可用，探针价值有限）；
5. 到达与拾取之间的帧级滞后 → 改成"连续两次投影一致才采样"，匹配率提升到 4/6 但未闭合。

**结论边界**：重放基础设施（执行、对账、五态判定、分叉取证）可用且已被真实运行验证；**"同构建确定性重放"未达成**，不得对外宣称。下一步（D4）候选：把"到达判定"与"状态提交"分开采样并允许一次补偿重采（`arrived` 后再等一次状态变化），或改用"只在离散状态（submitted/nextStation/failCount）上对账、位置只报偏移"。

---

## 12. D4 实测记录（2026-11-10 02:1x–02:3x）——D3 判据闭合

按 D3 结论里给的两个候选**都做**（先分层、再补偿重采），判据闭合。

| 项 | 实测值 |
|---|---|
| 改动 | `repro.ts`：`discreteProjection`/`discreteDigest`（离散层）、`playerPosition`/`positionDelta`（位置层）、`awaitCommitted`（到达后等状态变化再采样）；步骤新增可选 `position` 字段；`l6.ts` 与 `repro-replay.ts` 共用同一套采样与摘要函数 |
| 判定口径 | 分叉只看离散状态（level/status/actionId/legalActions/gate/tokens 离散字段）；位置只写 `positionReport` 与 `maxPositionDelta`，**不参与判定** |
| 全量 check | **37.2s DONE PASS**（tsc 6.4 / test 18.6 / build 10.1），**189 项** |
| 真实链路 1 | 录制→重放：`state=same`、`matched 6/6`、`maxPositionDelta 0.04m` |
| 真实链路 2–3 | 同一记录再重放两次：`same`、`6/6`、`maxPositionDelta 0.03m`（63.9s / 65.6s） |

**为什么两次修正缺一不可**：只做分层时仍有 1–2 步分叉（拾取提交滞后被算成状态差）；只做补偿重采时位置抖动仍会制造假分叉。两者叠加才达到 6/6。

**结论边界**：证明"同构建、同录制、同视口下可逐步对账"；**不证明**跨构建可复现，也不证明玩法正确。位置偏移只作参考（当前 0.03–0.04m），未设阈值断言。

---

## 13. D5 实测记录（2026-11-10 02:2x–02:4x）——差分最小化 v0

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/minimize.ts`（`goalFromRepro` / `chooseMinimalPrefix` / `runReproMinimize`）；`tests/minimize.test.ts`（8 项） |
| 修改 | `repro.ts`（`takeSteps`：截断+重编号，用于每一轮候选）；`repro-replay.ts`（拆出 `runReproReplayRecord`，返回 `finalProjection`，让最小化复用重放而不另写驱动器）；`cli.ts`（`repro minimize` + `--max-evaluations`）；`usage.ts`；`errors.ts`（`MINIMIZE_GOAL_UNKNOWN`） |
| 全量 check | **32.6s DONE PASS**（tsc 5.8 / test 16.1 / build 8.9），**197 项**；docs:check 26 份 PASS |
| 真实最小化 | 源 6 步 → **最短 3 步**（`repro-2ea589d0cf72`），**62.8s / 3 次评估**（19.6s、18.3s、23.1s） |
| 每轮验证 | k=1 `same` 目标未达 → k=2 `same` 未达 → k=3 **`same` + 达成** |
| 产物 | `runs/repro-minimize-*/{minimized.json, result.json, report.md}` |

**为什么是 3 而不是 4**：`l6.sequence_valid` 在第三个 token（C）提交时就已置真；第 4 步「走到校验屏障」触发的是另一个结果（`REGEX_GATE_PASS`）。所以对目标 `sequence_valid` 而言，原记录的后 3 步（屏障、reset、诱饵）都是冗余的——这条结论由真实重放逐轮验证得出，不是静态推测。

**关键设计**：前缀的状态历史只由前 k 个动作决定，因此「截断记录 + 重放」本身就是一次有效回合验证，无需另写浏览器驱动器；每轮都用 `same` 作客观判据。

**v0 边界（明确未做）**：只压缩前缀，不做任意子序列删除；`waitMs`/`prepareMs` 未压缩；位置层不参与判定；最小化不改变 `expected`，因此"目标"必须在记录里可识别，否则报 `MINIMIZE_GOAL_UNKNOWN`。

---

## 14. D6 进度（2026-11-10 02:2x）：实现与单测完成，端到端待跑

| 项 | 状态 |
|---|---|
| 语义澄清（前置） | `timing.prepareMs` = 首动作前**真实等待**（可压缩）；`step.waitMs` = **结算超时预算**（不是采样延迟，压缩它只降上限） |
| 新增 | `sequence-run.ts`：`executeSequence`（跑任意序列并返回终态，供删除/压缩候选使用）；`minimize.ts` 增加 `rankRemovalCandidates`（无状态变化的步骤优先、其余从后往前）、`terminalEquivalent`（只比离散终态）、`runReproMinimizeDeep`（删除→重录→重放验证闭环 + prepareMs 减半） |
| CLI | `repro minimize <path> --mode deep\|prefix [--max-evaluations N]`（deep 为默认；`verifiedSame=false` 时退出码 1） |
| 单测 | `tests/minimize.test.ts` **11 项**全过；全量 **213 项 / 31 文件** PASS、typecheck PASS |
| 端到端 | **未执行**——检测到并行会话正在跑浏览器验证（`runs/repro-replay-*` 02:30:46、`l6-*` 02:30:28，`webgl-adapter.ts` 02:31 仍在写），为避免两边数据互相污染而主动让路 |

**待跑命令**（并行线空闲后）：

```powershell
$rp = "runs/<l6-id>/repro.json"
npm run cli -- repro minimize $rp --mode deep --max-evaluations 6
```

**预期与判据**：L6 记录（6 步）中，屏障/reset/诱饵三步对 `sequence_valid` 目标冗余（D5 已用前缀验证到 3 步）；deep 模式的删除候选会先试"无状态变化"的步骤，因此预期至少删 1 步并输出 `verifiedSame=true`。**若 `verifySame=false`，说明最小记录不可信，必须人工核查，不得当作成功。**

**并发提示（重要）**：本轮期间另一条会话持续改写同一批模块（`repro.ts` 升到协议 0.2 并新增 `sampleObservation`、`repro-replay.ts`、`l6.ts`、`sequence-run.ts`、`webgl-adapter.ts`），我的代码已按其新 API 对齐；但**浏览器类验证同一时间只能一边跑**，否则 `runs/` 与端口 8170 会互相干扰。

---

## 15. D6 端到端实测（2026-11-10 02:4x）——判据通过

| 项 | 实测值 |
|---|---|
| 源记录 | `l6-1794249005413`，6 步（A/B/C/屏障/reset/诱饵），`prepareMs=9000` |
| 最小化结果 | **4 步**（`repro-9677f8d449f7`） |
| 删除的步骤 | 原序号 **3（校验屏障）** 与 **4（reset）** |
| `verifiedSame` | **true**（重录后原样重放一致） |
| 评估次数 / 耗时 | **7 次 / 199,108ms**（平均 28.4s/次） |
| `prepareMs` | 9000 → **9000（未压缩）**：本轮预算主要用于删除候选与重放验证 |
| 全量 check（代码侧） | typecheck PASS；`tests/minimize.test.ts` 11 项 PASS |

**过程中抓到的两个真实缺陷（都已修）**：

1. **基线判据写错**：最初只看"终态是否满足目标"，但整条序列末尾是 reset + 诱饵，`sequenceValid` 必然为假 → 改为**目标在过程中达成过**（`goalMetInRun`，逐投影扫描）。这是 D6 第一次真实跑才暴露的问题。
2. **只加字段没导入**：`discreteProjection` 未导入导致 typecheck 失败（`TS2304`），已补。

**口径说明**：`evaluations=7` 超过传入的 `maxEvaluations=6`，是因为**最后一次重放验证不计入候选预算**（它只验成品，不再删步骤）。删除候选+prepareMs 实验共 6 次。

**判据复述**：删除/压缩只在「目标仍达成」且「终态离散投影不变」时被接受；接受后必须重录并重放一次，`same` 才算闭环。本次两项都满足。

**结论边界**：证明"6 步的 L6 记录可以压到 4 步且仍逐步一致"；**不证明**对任意游戏/任意序列都能压缩，也不证明玩法正确。`prepareMs` 的压缩效果未在本轮验证（需要更大的预算窗口）。

---

## 16. D7 实测记录（2026-11-10 02:5x）——复现固化 + check 第四步

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/promote.ts`（`promoteRepro` / `verifyPromoted` / `listPromoted`）；`tests/promote.test.ts`（4 项） |
| 修改 | `cli.ts`（`repro promote`、`repro verify-promoted`）；`check.ts`（新增第 4 步 `promoted`）；`usage.ts`；`errors.ts`（`PROMOTED_*`） |
| 存放 | `.playraanger-local/repro-cases/<id>/repro.json` + `repro-registry.json`（**不在 runs/**，避免被 `clean` 清掉） |
| 幂等实测 | 同一记录连续固化两次：`created=true` → `created=false`，`registryCount` 恒为 **1** |
| 校验实测 | `repro verify-promoted` → `cases=1, failures=[], ok=true` |
| `npm run check` | **28.1s DONE PASS**：typecheck 4.0s / test 14.2s / build 6.7s / **promoted 1.6s** |
| 全量测试 | **217 项 / 32 文件** PASS |
| 额外修复 | `promote.ts` 的 `noUncheckedIndexedAccess` 索引返回值补默认值；`patrol.ts` 的 `result.perf` 空值守卫（该文件同时被并行会话改动，已复核） |

**幂等为什么成立**：`id` 由场景内容摘要派生（D1），同一份复现无论固化多少次都落在同一个 `.playraanger-local/repro-cases/<id>/` 上；第二次直接返回 `created=false`，不新增、不覆盖。

**校验口径（每次 check 都做）**：文件是否存在 → 能否解析 → `id` 是否与内容摘要一致。任何一项不符即失败（`PROMOTED_FILE_MISSING` / `PROMOTED_ID_MISMATCH`），且**不开浏览器**（1.6s）。

**边界**：只读校验不等于重放通过——真正"每次 check 都重放"在浏览器侧太贵（每例 ~15–60s），本轮刻意不默认开启；如需开启，建议另设 `--with-repro-replays` 开关（未实现，不做成默认承诺）。

---

## 17. D8 实测记录（2026-11-10）——日志摄入 Scout 最小版

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/ingest.ts`（`extractEventId` / `buildTimeline` / `sanitizeNote` / `summarizeIngest` / `runIngest`）；`tests/ingest.test.ts`（7 项） |
| 修改 | `cli.ts`（顶层 `ingest` 命令）；`usage.ts`（knownCommands + 帮助）；`errors.ts`（`EXPLICIT_INGEST_REQUIRED` / `INGEST_EMPTY_INPUT`） |
| 真实摄入 | `runs/l6-1794230044780/artifact.json`（95 条 console） |
| 结果 | **95 → 52 个事件，33 个唯一事件 id，条目压缩 45.3%**；摘要字符 2624 / 原始字符 5709（少 54.0%） |
| 产物 | `runs/ingest-*/{signal.json, report.md}` |
| `npm run check` | **29.4s DONE PASS**（typecheck 4.1 / test 15.3 / build 6.5 / promoted 1.7），**246 项** |

**结构**：原始消息 → `extractEventId`（30+ 条结构化标记表 + 兜底）→ `buildTimeline`（连续同类合并为 `repeat`）→ `sanitizeNote`（绝对路径/Bearer 遮蔽 + 120 字截断）→ `signal.json`。

**一个有用的副产品**：严重度是按**内容**而不是 `console.type` 判的——L6 那份 artifact 的 `console.type=error` 只有 2 条，但摄入后识别出 **5 个 error 事件**（含 `ERROR: Shader`、GPU 不支持的 shader），另有 **6 个 warn**。这比原始 console 计数更接近"真正需要处理的问题"。

**判据边界**：摄入只做"日志 → 时间线"的压缩与归类，**不做根因推断**（那是 D9）；`repeat` 合并只处理连续同类，跨段重复不去重（保持顺序语义）。

---

## 18. D9 实测记录（2026-11-10）——信号 → 候选断言与动作

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/derive.ts`（`candidatesFromTimeline` / `runDerive`，含 8 条规则 + fallback）；`tests/derive.test.ts`（8 项） |
| 修改 | `cli.ts`（顶层 `derive`）；`usage.ts`；`errors.ts`（`EXPLICIT_SIGNAL_REQUIRED` / `SIGNAL_TIMELINE_MISSING`） |
| 真实派生 | 对 D8 的 `ingest-1794274269773/signal.json`：**6 个候选（3 blocking / 3 advisory）** |
| 产物 | `runs/derive-*/{candidates.json, report.md}` |
| `npm run check` | **33.4s DONE PASS**（tsc 4.3 / test 17.9 / build 8.6 / promoted 1.3），**280 项**（并行会话同期也加了测试） |

**规则形态（机器可消费，不是一句"有个 404"）**：

```json
{ "ruleId": "webgl.no_http_errors", "severity": "blocking",
  "expression": { "kind": "count_lte", "eventId": "resource.http-error", "max": 0 },
  "action": { "kind": "add-or-remove-resource", "note": "…" } }
```

**判级口径**：事件严重度为 error → blocking（`max=0`）；为 warn → advisory（不阻断）。这条在测试里被我先写错过一次（把 warn 级音频事件期望成 blocking），已按口径修正测试而非放宽规则。

**未收录事件** → `custom.review_event` + advisory，**不猜原因**；`info` 事件不产生候选。

**边界**：动作只是**提示**（`action.kind` + `note`），不修改游戏；表达式供后续 Guard 消费，本轮尚未接 CI 判定。

---

## 19. D10 实测记录（2026-11-10）——端到端报告段

> 中断后续跑：本轮开始时 8170 服务已停，已用 `python -m http.server 8170` 在本地 WebGL 构建目录重新拉起（实测 `GET /` = 200）。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/dossier.ts`（`dossierMarkdown` / `buildDossier`）；`tests/dossier.test.ts`（4 项） |
| 修改 | `cli.ts`（`repro dossier <runDir> [--candidates] [--minimized]` + 两个选项）；`usage.ts` |
| 真实生成 | `l6-1794249005413` + `derive-*/candidates.json` + `repro-minimize-*/minimized.json` |
| 结果 | **blocking 3 / advisory 3，repro=`repro-bc0195faaa88`，minimized 4 步，生成耗时 26ms** |
| 产物 | `runs/dossier-*/{dossier.md, dossier.json}` |
| `npm run check` | **38.3s DONE PASS**（tsc 4.2 / test 25.0 / build 5.9 / promoted 1.5），**405 项** |

**报告结构（沿用四节纪律）**：结论（运行/复现/最小化/候选四处聚合）→ 证据（console/pageError/p95/软件渲染/repro id/最小 id，阻断候选进表格、提示候选进列表）→ 限制 → **未知（强制非空）**。

**为什么不把四类证据塞进同一个 JSON**：运行结果、复现记录、最小化、候选断言分别在四个目录、由四个命令产出；报告层只做"缝合 + 口径声明"，不改写原始证据，避免出现"报告与产物不一致"。

**边界**：报告只陈述已存在的证据；缺哪类就写"未提供"，不补空话。D10 计划里的"人工复现 3 条缺陷的计时对照"**本轮未做**（需要人工按传统方式复现并计时，属独立实验，不在本轮自动链内）。

---

## 20. D11 实测记录（2026-11-10）——只补 GUID 闭包与符号链接防护

### 20.1 与 `asset-truth` 的能力对照（先查重，再动手）

| 判据 | `asset-truth` 现状 | D11 结论 |
|---|---|---|
| 图元代替美术 | ✅ `PRIMITIVE_INSTEAD_OF_ART` 等 8 类 | **不重复** |
| 纹理 key / 路径 / 构建产物 / 哈希 | ✅ 已覆盖 | **不重复** |
| 契约棘轮（带债进场、到期） | ✅ 已实现 | **不重复** |
| 台账跨构建 diff | ✅ `assetLedgerDigest` | **不重复** |
| **Unity `.meta` GUID 断链** | ❌ 文档 §5 明写"尚未实现" | **D11 补** |
| **符号链接逃逸防护** | ❌ 代码里无 `lstat`/`realpath` | **D11 补** |

### 20.2 实现与实测

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/asset-closure.ts`（GUID 索引、闭包判定、realpath 逃逸防护）；`tests/asset-closure.test.ts`（9 项） |
| CLI | `asset-closure --project-root <dir> --scan <rel,rel> [--index-package-cache]` |
| 真实运行 | RegexRealm `Main.unity` + `Level1.unity`：**索引 2086 个 GUID，37 条判定，7.5s**（预算 60s） |
| 有 PackageCache 时 | 7094 个 GUID、34 条判定，但 **42s** → 改为**可选开关**，默认不开 |
| `npm run check` | **39.1s DONE PASS**，**414 项** |

### 20.3 真跑暴露的四个假阳性源（都已修）

1. **base64 文件夹 GUID**：本项目 600+ 个 `.meta` 是 48 字节 base64（`folderAsset: yes`），只认 32 位十六进制会把文件夹引用全判成断链；
2. **目录也算存在**：文件夹 meta 指向目录，`isFile()` 判定会误报；
3. **Unity 内置 GUID**：`0000…f000…`、默认字体等无 `.meta`，必须显式放行，否则淹掉真问题；
4. **包内资源**：TMP/URP 的 meta 在 `Packages/`（或 `Library/PackageCache`），只索引 `Assets/` 会误报。

### 20.4 一条真实断链样本

```yaml
# Assets/Scenes/Level1.unity:231
- _BaseMap:
    m_Texture: {fileID: 2800000, guid: 968487585ac948c4794f84a41bdaf95f, type: 3}
```

该 GUID 在 `Assets/`、`Packages/`、`Library/PackageCache/` 三处都没有 `.meta` —— 场景内嵌材质引用了一张已不存在的贴图（实机上会显示缺失贴图）。这是 `asset-truth` 的契约式检查抓不到的一类。

**边界**：只判"引用是否闭合"，不判"该不该用这张图"；只读；不递归扫全项目（仅 Assets/Packages，另可选 PackageCache）；二进制或超限文件不解析（报告明确写出）。


---

## 21. D12 实测记录（2026-11-10）——规则即数据：配置不变量包 v1

### 21.1 为什么是这四类（每类都对应一次真实事故）

| 事故面 | 真实事故 | 判据来源 |
|---|---|---|
| tag 声明 | `TagManager.asset` 的 `tags: []` → `CompareTag("Enemy")` 恒 false，近战命中/爆炸/部位识别全废（2026-11-01） | `tags` 段缺项、重复声明 |
| 层表 | 层表被截短/层名重复 → 遮罩、射线、物理查询静默错位 | 层表长度必须 32；层名不得重复；必需层存在且索引不低于约定 |
| 碰撞矩阵 | 关掉一对层 → 角色穿墙或触发器永不触发（不报错） | `m_LayerCollisionMatrix` 可解析；`mustCollide` 对必须为 1、`mustNotCollide` 对必须为 0 |
| WebGL 剥离 | `Extreme + stripEngineCode=1` 删掉 UI/字体/碰撞体/SendMessage 接收者：构建 Succeeded、运行时 `ArgumentNullException` + wasm 越界（2026-11-08） | `Assets/link.xml` 必须存在且包含约定 token |

### 21.2 实现与实测

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/preflight-rules.ts`（YAML 列表/矩阵解析 + 纯判定 + 运行器）；`packages/runner/preflight-rules/regexrealm.json`；`tests/preflight-rules.test.ts`（**21 项**） |
| CLI | `preflight-rules --project-root <dir> --rules <pack.json>`（high 置红；medium 只报告） |
| 真实运行 | RegexRealm：**PASS，0 条判定，14ms**（checked：tags 1 / layers 1 / physics 1 / stripping 6） |
| 历史事故回放 | **拦截 10/10**（tags 空、tag 重复、tags 段缺失、层表截短、层名重复、必需层缺失、层被挪位、必需碰撞对被关、矩阵不可解析、link 保留项缺失）；**误报 0/1**（健康基线零判定） |
| `npm run check` | 见 §21.5 |

### 21.3 三条判定口径（避免"假绿"）

1. **缺文件不等于通过**：`TagManager.asset` 缺失 → `tag.manager_unparsed`（high）；`link.xml` 缺失 → `stripping.link_xml_missing`（high）。
2. **规则引用未声明的层只报 medium**：规则包写错不应把项目判红，但也必须显式报出来（`physics.pair_blocked` medium + 说明"该条未生效"），不静默跳过。
3. **层表判长度不判"非空层数"**：Unity 允许空槽，`- ` 是合法值；按长度 32 判定才能抓住"整体错位"。

### 21.4 边界

- 只读三个文件（TagManager / DynamicsManager / link.xml），**不解析场景与 prefab**——"Player 物体没打 tag"这类对象级问题不在本日范围。
- 不判断"这个 tag/层该不该用"，只判断规则包声明的项是否成立；规则由人写，工具不裁决。
- 碰撞矩阵是**行/位**判定（第 i 个 word 的第 j 位），不做对称性修复；矩阵形态异常时明确报"不可解析"，不猜。
### 21.5 当日门与测试

- `npm run check`：**4/4 PASS，DONE PASS，约 32s**（typecheck 3.8 / test 20.8 / build 6.0 / promoted 1.2）。
- 全量测试：**44 文件 / 435 项**（本日新增 21 项）。
- `npm run docs:check`：**79 份 PASS**。
- 结论：D12 的验收口径（回放 10 条历史事故的拦截数与误报数）已用测试固化，不需要人工逐条点。

---

## 22. D13 实测记录（2026-11-10）——包体增量预测

> 先查重：仓库现有的 `budget` 全是"时间预算"（`ASSET_CHECK_BUDGET_MS`）或"改动预算"（`change-guard` 的文件/行数），**没有资产体积预测**；D12（`preflight-rules`）只做配置不变量。故 D13 是真实缺口。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/preflight-budget.ts`（格式字节表、mip 4/3、mesh 顶点+索引、`evaluateBudget`、`runPreflightBudget`）；`tests/preflight-budget.test.ts`（7 项）；`examples/budget-plan-regexrealm.json` |
| CLI | `preflight-budget --plan <plan.json>`（超预算退出码 1；`budgetMb: null` 只报告） |
| 历史校准 | 4 张 2048² BC1 无 mip → **预测 8.0 MiB**；当时实测 WebGL data 增量 **+8.5MB** → 误差 **+5.9%（偏保守）** |
| 真实示例跑 | 4 贴图 + 1 个 12k 顶点机甲 → **8.5 MiB / 预算 15 MiB / 未超**（贴图 4×2.0，网格 0.5） |
| `npm run check` | **50.8s DONE PASS**，**442 项**；docs:check 79 份 PASS |

**口径**：预测 = 宽 × 高 × 每像素字节 × （mip 时 ×4/3）；模型 = 顶点×属性字节 + 索引×索引宽。**这是导入前预测，不是构建实测**，最终以构建日志 `PKG_BUDGET_RESULT` 为准。

**边界**：不读真实导入设置（平台覆盖、sprite atlas、图集压缩都不建模）；不做压缩率假设（贴图已是 GPU 压缩格式，brotli 增益有限）；未知格式直接报错，不猜。

---

## 23. D14 实测记录（2026-11-10）——三类体检的增量对比

> 查重结论：`asset-truth` 的台账只覆盖"资产接线"（`assetLedgerDigest` / `ASSET_DEGRADED`）；`patrol` 的基线对比只覆盖巡检任务。**没有**跨"规则不变量 + GUID 闭包 + 包体预测"的增量层，故 D14 只补这一层，不新建第二套台账。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/preflight-diff.ts`（`collectEvidence` / `diffEvidence` / `runPreflightDiff`）；`tests/preflight-diff.test.ts`（8 项） |
| CLI | `preflight-diff --baseline <dir> --current <dir>`（有新增或不可比 → 退出码 1） |
| 真实对比 | 两次包体预测（4 贴图 → 5 贴图）：**introduced 1（ground_e）、persistent 5、changed 1（总量 8.5→10.5 MiB）、resolved 0、comparable=true、blocking=true** |
| `npm run check` | **38.6s DONE PASS**，**450 项**；docs:check 79 份 PASS |

**四态 + 可比性**：`introduced`（新增）/ `persistent`（仍在）/ `resolved`（已消失）/ `changed`（严重度或数值变化）。  
`resolved` 只在**检查面一致且检查范围一致**时给出——范围指纹来自：规则包 `packId + checked 计数`、闭包 `indexedGuids`、预测 `targetId`。范围不同（例如一次开了 `--index-package-cache`）判不可比，**不把"没查"说成"已修复"**。

**边界**：只对比已有产物，不重新体检；不解析场景/prefab 内部对象；`budget` 的数值变化按 MiB 精确比较，不做阈值容差。

---

## 24. D15 实测记录（2026-11-10）——单入口 + 60 秒门

> 命名冲突处理：`preflight` 已被**模型服务预检**占用，汇总入口因此叫 `preflight-suite`，不改既有命令语义。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/preflight-suite.ts`（三阶段编排 + 60s 门 + 基线对比）；`tests/preflight-suite.test.ts`（5 项） |
| CLI | `preflight-suite --project-root <dir> [--rules <pack>] [--scan <rel,rel>] [--plan <plan>] [--baseline <dir>] [--max-seconds 60]` |
| 真实跑（RegexRealm） | rules **12ms / 0 判定**；closure **5768ms / 37 判定（FAIL）**；budget **14ms / PASS**；合计 **5,794ms**（预算 60s，**未超**） |
| 判定 | `blocking=true` —— 仅因闭包阶段有真实断链；不是工具自身失败 |
| `npm run check` | **29.3s DONE PASS**，**455 项**；docs:check 79 份 PASS |

**编排规则**：三个阶段各自独立产出并**复制进同一个目录**（`report.json` / `closure.json` / `budget.json`），因此 `--baseline` 与 `preflight-diff` 可以直接消费这个目录，不需要先手工搬运文件。

**阻塞条件（三条，任一即 FAIL）**：任一已执行阶段失败；总耗时超 `--max-seconds`；与基线不可比或出现新增。**未启用的阶段记「否」，不把「没跑」当「通过」**。

**边界**：套件只编排，不含新判定；`--rules/--scan/--plan` 之外的证据类型不在范围内；超时按墙钟计算（含冷启动的 Node 开销）。

---

## 25. D16 实测记录（2026-11-10）——自动快照 + 可回滚

> 先读 `document-vault` 的安全边界：它**默认不覆盖**、恢复只导出副本。D16 只补"自动触发"与"可回滚"，并把覆盖做成**显式 `--apply` + 三道校验**。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/memory-undo.ts`（`snapshotIfChanged` / `undoLast` / `autoSnapshotSafe`）；`tests/memory-undo.test.ts`（6 项） |
| CLI | `memory-auto --project-id --project-root --files`；`memory-undo … [--apply]` |
| 真实演示 | auto#1 `created=true` → auto#2（未改）`created=false` 同一 snapshotId → 改内容后 auto#3 `created=true` |
| 回滚（默认） | `mode=copy`，导出到 `.playraanger-local/<project>/restores/restore-<uuid>/`，`originalProjectWritten=false`，文件仍是 v2 |
| 回滚（`--apply`） | 写回 v1，`restored=["notes.md"]`，`refused=[]` |
| `npm run check` | **45.4s DONE PASS**，**461 项**；docs:check 79 份 PASS |

**三道校验（缺一不写回）**：

1. 文件在"上一个快照"里必须有记录 —— 新增文件**不自动删除**（`ADDED_SINCE_PARENT`）；
2. 磁盘当前内容 == 最新快照记录的哈希 —— 快照后又被改过就拒绝（`CHANGED_SINCE_SNAPSHOT`），防止覆盖未保存编辑；
3. 写回前**再校验一次**（`CHANGED_DURING_UNDO`），防 TOCTOU。

**去重的意义**：`snapshotIfChanged` 只在内容变化时落一份，否则每次 run/check 都会堆快照；实测连续两次调用返回同一个 `snapshotId`。

**边界**：`undo` 只回到"上一个快照"，不回退到任意历史点（那用 `docs-restore-copy --snapshot`）；不处理符号链接目标；`--apply` 会写项目文件，属显式动作。

---

## 26. D18/D19 实测记录（2026-11-10）——误删提醒 + 保护库回收

### D18 `memory-watch`（只提醒，不自动恢复）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/watch.ts`（`detectChanges` / `runWatch`）；`tests/watch.test.ts`（5 项） |
| CLI | `memory-watch --project-id --project-root --files [--seconds 30] [--once]` |
| 基线选择 | **取最近一次快照**，不取"启动瞬间"——否则已经丢了的东西会被当成正常 |
| 真实演示 | 改动 `runs/memory-demo/notes.md` 后 `--once`：**首次轮询 51ms 就报 `MODIFIED`**，事件落 `runs/watch-*/watch.json`，退出码 1 |
| 行为 | 只打印 `[watch] MODIFIED …` 与恢复命令；**不改文件** |

### D19 `memory-gc`（保留 N 个 + 无引用对象）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/vault-gc.ts`（`planGc` / `applyGc`）；`tests/vault-gc.test.ts`（4 项） |
| CLI | `memory-gc --project-id --project-root [--keep 20] [--yes]`（默认 dry-run） |
| 真实 dry-run | demo 项目：`total=2 / keep=1 / deleteSnapshots=1 / deleteObjects=1 / bytesFreed=506 / applied=false`，随后 `docs-history` 仍是 **2 条** |
| 安全规则 | 永不删最新 N 个；只删**没有任何保留快照引用**的对象；`--yes` 才真删 |
| `npm run check` | 两轮合计后 **45.4s DONE PASS**，**470 项**；docs:check 79 份 PASS |

**为什么 D18 的基线必须是快照**：以启动瞬间为基线，第一次运行永远"无变化"，而用户真正关心的是"相对上次确认的版本丢了什么"。

**为什么 D19 不按时间删**：时间策略会在"一天写了 50 版"时删掉刚确认的版本；按"保留最新 N 个 + 引用可达性"删，才不会删到正在用的对象。

**边界**：`watch` 是有界任务（≤1 小时），不是常驻进程；`gc` 不压缩对象内容（只做引用回收），也不跨项目删除。

---

## 27. D20 实测记录（2026-11-10）——三次误删演练

### 27.1 演练暴露并修掉的三处真缺陷

| # | 问题 | 修法 |
|---|---|---|
| 1 | `undo` 只有"回到上一个快照"一种语义，**文件被删时恢复的是更旧的版本** | 增加 `--to latest`（回到最后快照）与 `--to parent`（默认，撤销上次改动） |
| 2 | 目标文件已被删除时，`realpath(文件)` 抛 ENOENT，恢复直接失败 | 只对**父目录**做 realpath，再拼回文件名 |
| 3 | 覆盖会静默丢弃磁盘上的内容 | `--to latest` 写回时记录 `discarded: [{path, sha256}]`，事后可追查 |

### 27.2 三次演练结果（删除 → 提醒 → 导出 → 写回）

| 次 | auto | watch（墙钟） | 检出延迟 | undo 导出 | undo 写回 | 恢复内容 | 结果 |
|---|---|---|---|---|---|---|---|
| 1 | 1.85s | 1.49s | **30ms** | 1.57s | 1.64s | `drill-1` | ✅ |
| 2 | 1.50s | 1.57s | **45ms** | 1.43s | 1.40s | `drill-2` | ✅ |
| 3 | 1.44s | 1.25s | **46ms** | 1.39s | 1.39s | `drill-3` | ✅ |

- **成功率 3/3**，内容逐字节一致（`ok=True`）。
- 墙钟 1.2–1.9s 里绝大部分是 `npm run` 启动开销；**真实检出延迟 30–46ms**，远低于 5s 目标。
- `npm run check` **48.2s DONE PASS**，**473 项**；docs:check 79 份 PASS。

### 27.3 文档

`docs/TROUBLESHOOTING.md` 新增第 14 节「文档被误删 / 被覆盖」：三步流程（`docs-history` 确认有底 → `memory-undo --to latest` → 确认后 `--apply`）、`--apply` 四种拒绝的原因与处理、`memory-gc` 清理、以及"保护库≠Git/异地备份"的边界说明。

**边界**：演练用的是 `runs/memory-drill/` 这份临时项目，不是真实设计稿；三次演练都在同一台机器、同一磁盘上，**不覆盖磁盘损坏或整机丢失**。

---

## 28. D21 实测记录（2026-11-10）——跨端矩阵（含"PC 不可用"的如实标注）

> 查重：`patrol` 明确 `nativePlatforms: false`，仓库无平台抽象、无矩阵层（`grep platform|matrix` 只命中 build-info 的字段与碰撞矩阵）。D21 只补"平台 × 重复"这一层。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/platforms.ts`（平台注册表 + 单平台执行）、`packages/runner/src/matrix.ts`（`classifyPlatform` / `judgeMatrix` / `runMatrix`）；`tests/matrix.test.ts`（7 项） |
| CLI | `repro matrix <repro.json> [--repeats 2] [--platforms webgl,desktop]` |
| 真实跑（L6，2 次） | webgl **consistent**，终态摘要 `df181f6db6680bbf1252a87cb0e1fa3b`（与 D6 的 baselineDigest 完全一致）；desktop **unavailable**；`crossPlatform.comparable=false`；**不阻塞** |
| 耗时 | **71.3s**（2 次执行，单次约 35s，含 9s 规则卡等待） |
| `npm run check` | **32.7s DONE PASS**，**480 项**；docs:check 79 份 PASS |

**三档判定**：

| 档 | 条件 | 处理 |
|---|---|---|
| `consistent` | 同平台多次终态摘要相同 | 正常 |
| `flaky` | 同平台多次不同 | **隔离**：算测试债，不判产品坏 |
| `failed` | 任一次报错 / 未就绪 | 阻塞 |

**PC 端为什么是"不可用"而不是"通过"**：`PlayRangerBridge` 只在 WebGL 注入，PC 构建没有状态读取通道。拿截图猜状态会得到"看起来一样"的假结论，所以注册表如实写 `available:false` + 原因，`crossPlatform.comparable=false`。**这不是没做，是明确做了"不能做"的判定。**

**边界**：矩阵只比"终态离散摘要"，不比逐步时序、不比帧率、不比其他平台的截图；单平台时不给跨端结论（`comparable=false`）。

---

## 29. D23 实测记录（2026-11-10）——状态级结构断言

> 查重：`patrol` 的 `assert-visible` / `assert-text` 是 **DOM 选择器级**，`visual-review` 是 **VLM 语义级**（要凭据）。**游戏状态级**的结构断言没有，D23 只补这一层；不做像素比对。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/structure.ts`（`StructureRulesSchema` / `structuralFindings` / `runStructureCheck`）；`tests/structure.test.ts`（6 项）；`examples/structure-rules-l6.json` |
| CLI | `repro structure <repro.json> --rules <rules.json>`（high 置红） |
| 真实跑（L6） | **0 判定**，终态摘要 `df181f6db6680bbf1252a87cb0e1fa3b`，**36.7s** |
| `npm run check` | **38.5s DONE PASS**，**486 项**；docs:check 80 份 PASS |

**五类规则（都由人写，工具不猜）**：

| 规则 | 判据 | 严重度 |
|---|---|---|
| `requirePaths` | 字段存在且非 null | high |
| `minArrayLength` | 数组元素数下限（如 tokens ≥ 6） | high |
| `requireValues` | 离散取值集合（如 station 覆盖 0/1/2） | medium |
| `numericRanges` | 数值闭区间（如 player.z ∈ [0,70]） | high |
| `finiteNumbers` | 全量扫描 NaN / Infinity（含嵌套与数组） | high |

**为什么不做像素比对**：动画、抗锯齿、字体渲染在两次运行间天然有差异，像素 diff 误报高且**不能解释原因**；状态结构不同，它可以指到具体字段。

**边界**：只跑一次（重复稳定性归 `repro matrix`）；只判结构不判玩法；规则包 `strict`，写错字段名直接报错而不是静默忽略。

---

## 30. D22 状态：阻塞在跨仓前提（未做）

`desktop` 平台在 `platforms.ts` 里已注册但 `available:false`，原因写死为"PC 构建没有状态桥（Bridge 仅在 WebGL 注入）"。

**要打开它需要**：在 RegexRealm 侧把 `PlayRangerBridge`（或其等价物）接进 PC 构建，暴露 `observe/act` 两个入口。这是**另一个仓库的产品改动**，不在本仓自动链内。

**在那之前不做的理由**：没有状态通道时，唯一能做的只有截图比对——那是 D23 明确拒绝的判据（误报高、不能归因）。

---

## 31. D26 实测记录（2026-11-10）——性能守门

> 查重：`patrol` 已经采 p50/p95/max、卡顿帧、长任务，并与基线比比值（周期巡检）；`asset-truth` 的 `ASSET_CHECK_BUDGET_MS` 是**体检耗时**不是帧时间。缺口只有两格：**soak 内存斜率** 与 **统一判定/最差分段**。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/perf-gate.ts`（`frameStats` / `slopePerMinute` / `evaluatePerf` / `runPerfGate`）；`tests/perf-gate.test.ts`（9 项）；`examples/perf-input-l6.json` |
| CLI | `perf-gate --input <series.json>`（超预算退出码 1） |
| 真实跑（L6 实测聚合） | 样本 **240**、p50 **6ms** / p95 **7ms** / max **7ms**、卡顿 **0**；预算 p95 33.3ms → **PASS**；最差分段 `L6(7ms)` |
| `npm run check` | **50.7s DONE PASS**，**495 项**；docs:check 80 份 PASS |

**判据**：只看 p95 与卡顿帧，**平均帧不作判据**；内存斜率用最小二乘，<2 个采样点不判；分段只报"最差的一段"，没有分段数据就不归因。

**测试里钉死的一条**：100 帧里只有 1 帧慢（1%），p95 必须**不**报红——如果报红，说明实现把最大值当成了 p95。

**诚实的缺口**：`memory` 序列目前**没有真实来源**——bridge 报帧时间但不报内存，soak 斜率只用单测里的合成序列验证过，**没有跑过真实 10 分钟 soak**。要么给 bridge 加内存采样，要么在 PC 侧用进程 RSS 采样，二选一之后再补真实验证。

**边界**：软件渲染（SwiftShader）的帧时间不代表硬件性能，输入里已带 GPU 标识；本模块不做归因猜测。

---

## 32. D31 实测记录（2026-11-10）——字形覆盖审计

> 为什么单独做：编辑器有 OS 字体回退，**缺字只在实机暴露**（豆腐块）。判据不能信运行时 `Font.HasCharacter`，只能拿「构建期导出的字符集清单」对比语料。

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/glyph-audit.ts`（`parseCharsetFile` / `needsGlyph` / `auditGlyphs` / `runGlyphAudit`）；`tests/glyph-audit.test.ts`（7 项） |
| CLI | `glyph-audit --charset <charset.txt> --source <语料,...>`（缺字退出码 1） |
| 真实跑（RegexRealm） | charset **1928 字形 / 364,192 字节**；语料 12 篇剧情 JSON + 知识卡 cards.json；唯一非 ASCII **1095** 字，**覆盖 1095，缺字 0**；3.8s |
| `npm run check` | **80.3s DONE PASS**，**502 项**；docs:check 80 份 PASS |

**判据**：非 ASCII 全算需要字形（含中文标点与全角符号），零宽/方向控制符除外；只统计**语料里真实出现**的字符，不按码表全量推断；缺字按出现次数排序并记录来源文件。

**与项目自建门的关系**：RegexRealm 自带的字体门扫的是"代码字面量 + 卡片 + 剧情"合计 1583 个唯一 CJK；本工具这次只扫了 13 个 JSON（1095 个）。**语料范围不同，数字不同属正常**，不是一方算错。

**边界**：只判"字符集里有没有这个字形"，不判字体渲染质量；不解析 TMP 图集；不覆盖 emoji（系统 emoji 字体不在项目子集里）。

---

## 33. D32/D33 实测记录（2026-11-10）——伪本地化 + 对比度语义

### D32 `pseudo-audit`（纯文本，不需要运行时）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/pseudo-locale.ts`（`pseudoLength` / `pseudoText` / `evaluatePseudo` / `runPseudoAudit`）；`tests/pseudo-locale.test.ts`（6 项）；`examples/pseudo-strings-regexrealm.json` |
| CLI | `pseudo-audit --input <strings.json>`（溢出退出码 1） |
| 真实跑 | `l8.extract`：15 字 → **+35% 后 23 字**，上限 20 → **溢出**；`menu.mech` 标 RTL → medium 提示 |
| 口径 | 按**码点**计数（中文/emoji 不受 UTF-16 长度影响），首尾各加一个标记括号（+2）；`maxChars` 必须由人给，不给只报长度 |

### D33 `contrast-audit`（文本用 CR，大色块用 ΔL*）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/contrast.ts`（`relativeLuminance` / `contrastRatio` / `lightness` / `deltaLstar` / `evaluateContrast`）；`tests/contrast.test.ts`（6 项）；`examples/contrast-pairs-regexrealm.json` |
| CLI | `contrast-audit --input <pairs.json>`（超门槛退出码 1） |
| 真实跑（RegexRealm 色板） | **白字 #EAF1FA 压金底 #FFD91A：CR 1.22 < 4.5 → FAIL**；面板 vs 背景、机甲深甲 vs 地面在**标准 CIELAB 下分别 15.7 / 15.4**，按默认门槛 6 判 **PASS** |

### 一条必须暴露的矛盾（本轮最有价值的发现）

项目自建色板门报的是「面板 vs 背景 **ΔL\* 5.0**（门 6，FAIL）」「机甲深甲 vs 地面 **2.4**（门 8，FAIL）」，而**标准 sRGB→相对亮度→CIELAB** 算出来是 **15.7 / 15.4**。

两者不是同一个刻度——要么项目门的 L* 实现与我不同（例如用了别的归一化或近似），要么历史记录里的数值不是标准 ΔL*。

**结论**：本工具**不宣称能复现**那两组数字；只能复现**黑白 ΔL\*=100、CR=21** 这类标准真值。要统一，必须先定一个刻度并写进两侧的门里——不能一边用 5/6/8、一边用标准公式，否则同一个色对会有两个互相矛盾的门。

`npm run check`：**66.6s DONE PASS**，**514 项**；docs:check 80 份 PASS。

---

## 34. P0 静态看板（2026-11-10，与并行会话合并后）

| 项 | 实测值 |
|---|---|
| 入口 | `dashboard [--limit 200] [--out <file.html>]` |
| 产物 | `runs/dashboard-<stamp>/`：`index.html` **276 KB**、`ledger.json` **194 KB**、`ledger.sha256` |
| 真实跑（200 个运行） | **pass 28 / fail 70 / unknown 3 / info 99** |
| 漏斗结论 | 「发现 27 · 重放一致 0 · 最小化 0 · 固化 1」 |
| 完整性 | `integrity: { checked: 3, failed: 0 }`（台账自校验） |
| `npm run check` | **42.9s DONE PASS**，**530 项**；docs:check 82 份 PASS |

**先做的诊断**：我先前那版有 **52 条 `unknown`**，逐个查类型后发现是三类——`determinism`（读 `report.json` 的 deterministic/artifactIdentical/leaks）、无 JSON 的夹具目录、以及真缺产物的 `l6`。合并后的版本把 unknown 压到 **3 条**，只剩"真缺 artifact 的运行"——这才算把"看不懂的格子"处理掉。

**口径仍然成立**：判不出就写 `unknown`（3 条保留），不默认成 pass；`fail 70` 大部分是真实判定失败（如资产闭包 37 条断链、包体超预算），不是工具故障。

**并发说明**：`dashboard.ts` 在 21:21 被并行会话重写（1189 行，新增 visual/sglang-eval/journal 类型、带 sha256 的 Reader、`ledger.json` 台账与自校验）。我**没有覆盖**它，只做验证与收口；我原版（约 380 行）已被其吸收。

---

## 35. P0 `import` 三次探测（2026-11-10）

| 项 | 实测值 |
|---|---|
| 新增 | `packages/runner/src/import-probe.ts`（`classifyHealth` / `classifyCapability` / `runImport`）；`tests/import-probe.test.ts`（7 项） |
| CLI | `import <url> [--timeout ms] [--health-only]` |
| **负例**：非 HTML | `http://127.0.0.1:8170/Build/WebGL.loader.js` → **blocked / `URL_NOT_WEBGL`**，**32ms** |
| **健康探测**：游戏根 | `http://127.0.0.1:8170/`（`--health-only`）→ **patrol-only / `OK_HEALTH_ONLY`**，32ms |
| **全链探测**：真实关卡 | `http://127.0.0.1:8170/?level=6` → **state-ready**，`legalActions` **8 项**（真实 token 名）、GPU=ANGLE AMD 880M，**6.75s** |
| `npm run check` | **52.1s DONE PASS**，**537 项**；docs:check 82 份 PASS |

**三档结论（必须区分，不许合并）**：

| 状态 | 条件 | 允许做什么 |
|---|---|---|
| `state-ready` | 有桥 且 `legalActions` 非空 | 状态断言、复现、最小化、矩阵 |
| `patrol-only` | 能打开但读不到状态 | 只做 DOM/截图/控制台诊断，**不承诺状态一致** |
| `blocked` | 非 WebGL / 不可达 / 需登录 | 不做任何结论 |

**失败码**：`URL_NOT_WEBGL`、`AUTH_REQUIRED`、`NETWORK_OR_CORS`、`HTTP_ERROR`、`NOT_READY`、`TIMEOUT`、`BRIDGE_MISSING`。

**一个真实发现**：游戏**根路径**（主菜单）读不到 `legalActions`，只有带 `?level=6` 的关卡页才有。说明"导入一个链接"必须由用户指明入口，工具不能假设首页就能测——这也解释了为什么第一次全链探测在根路径上会等到超时。

**边界**：只支持 http(s) 浏览器可访问构建；不注入脚本、不改对方页面；登录只支持手动登录一次。
