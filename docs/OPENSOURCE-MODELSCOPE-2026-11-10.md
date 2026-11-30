# PlayRaanger 魔搭开源方案

**时点**：2026-11-11 01:20（数字全部为本次实测，非引用旧值）
**状态**：方案定稿，**未执行任何发布动作**。代码工作树 128 条未提交，基线未冻结。
**纪律**：本文每个结论标注证据等级。凡标【未知】的，不得代推、不得写成既成事实。

| 等级 | 含义 |
|---|---|
| 【L1】 | 取得官方/权威**正文** |
| 【L2】 | 只取得标题、片段或海报索引 |
| 【实测】 | 本机命令实跑，附命令与时点 |
| 【设计】 | 本文提出的建议，尚未成为事实 |
| 【未知】 | 未取得，需人工确认 |

---

## 一句话结论

**不要把 PlayRaanger 包装成模型仓库。**

正确形态是三件东西分开放：

| 位置 | 放什么 | 理由 |
|---|---|---|
| **外部公开 Git 仓**（GitHub / Gitee，MIT） | 全部源码、`docs/`、测试、`examples/` | 魔搭**没有独立「代码仓库」栏目**，源码硬塞进模型库是错位 |
| **魔搭 Static 创空间**（`sdk_type: static`） | **预构建**的只读报告页 / 证据包 | 免 GPU、免费 CPU 档、点开即看；static 不支持构建步骤，只能放已构建产物【L2】 |
| **可选：MCP 广场 / Skills 中心条目** | 一行安装说明 + 指回外部仓 | 这是魔搭对「工具类」最自然的入口 |

评分与评审看的是「能不能点开看到东西」，不是「仓库类型对不对」。**把 CLI 伪装成模型仓库，只会在评审点开时暴露它不是模型。**

---

## 一、魔搭平台事实（只列核实过的）

### 1.1 资产栏目

魔搭**无独立「代码仓库」栏目**，现有：模型库 ModelHub、数据集 DatasetHub、创空间 Studio、Notebook、MCP 广场、Skills 中心、AgentHub。【L1】

### 1.2 创空间本身就是 Git 仓库

官方文档写明：**先创建空仓库、再通过 Git 提交代码**，可 `git clone https://www.modelscope.cn/studios/<owner>/<name>.git`。【L1】

→ 这意味着：**创空间的发布方式天然可以走 git**，不会把 `runs/` 整目录带走（见 §5.2）。

### 1.3 四种创空间类型

`gradio` / `streamlit` / `static` / `docker`。【L1】

- **`static`**：用于**已构建的 HTML**，入口 `index.html`，**不支持构建步骤**。【L2】
- **`docker`**：**必须监听 `0.0.0.0:7860`**，且**只向完成实名认证的用户开放**（需绑定阿里云账号）。【L1】

→ 本项目用 `static`。理由：报告页是纯静态产物，不需要 Node 常驻、不需要 GPU、不触发 Docker 的实名校验门槛。

### 1.4 资源配置

`platform/2v-cpu-16g-mem`（2 核 16G，**免费**）；另有 xGPU 两档（需加入「xGPU 乐园」）。【L1】

→ 用免费档。本项目 `static` 不需要算力。

### 1.5 配置文件 `ms_deploy.json`

字段：`sdk_type` / `sdk_version` / `base_image` / `resource_configuration` / `port` / `environment_variables`。【L1】

### 1.6 上传方式

网页 / CLI `modelscope upload` / SDK `upload_folder` / Git。默认分支 `master`，>5MB 建议 LFS。【L1】

---

## 二、许可证

### 2.1 结论：不用重选

根目录 `LICENSE` **已存在且是 MIT 全文**（21 行）。【实测】

```text
LICENSE:3   Copyright (c) 2026 PlayRanger contributors
```

魔搭 `docs/agreements/licenses.md` 枚举 **10 项**：Apache-2.0、GPL-2.0、GPL-3.0、LGPL-2.1、LGPL-3.0、MIT、AFL-3.0、ECL-2.0、CC-BY-4.0、CC-BY-NC-ND。【L1】

**MIT 在清单内 → 无需另选许可证。**

### 2.2 三条必须说清的边界（防止误读）

1. **该 10 项清单的原文限定是「目前 ModelScope 支持的模型和数据集开源 license」**，**不是第三方 npm 依赖白名单**。【L1】
   → 依赖里 `lucide=ISC` 不在 10 项内，**≠ 被魔搭禁止 ≠ 依赖不合规**。依赖许可属项目自身 `LICENSE` / `NOTICE` 核对范畴。

2. **创空间创建页的「许可证类型」可选枚举【未知】**。
   已核实：`docs/studios/create.md`【L1】只写「License：开源许可证，决定您的创空间遵循对应的开源协议」，不列枚举；`docs/studios/quick-create.md`【L1】三个 `ms_deploy.json` 示例（gradio/docker/static）**均无 `license` 字段**。
   → **不能据此推断创空间沿用同一份 10 项清单**。需人工登录 create 页确认。

3. **`package.json:4` 的 `private: true` 与 `LICENSE` 并不矛盾**。
   `private: true` 只表示「不发布到 npm」，与「代码开源」是两件事。准确表述是：**`package.json` 缺少 `license` 元数据字段**（实测 `grep -c '"license"' package.json` = **0**）。

### 2.3 依赖许可现状（仅读包内 `license` 字段，未核全文与传递依赖）

| 包 | 版本 | license 字段 |
|---|---|---|
| lucide | 1.70.0 | ISC |
| phaser | 3.90.0 | MIT |
| tsx | 4.23.15 | MIT |
| zod | 4.6.7 | MIT |
| @playwright/test | 1.65.0 | Apache-2.0 |
| @types/node | 24.19.2 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| vite | 8.3.6 | MIT |
| vitest | 5.1.0 | MIT |

**全部为宽松许可，可再分发。** 但「未核全文与传递依赖」这一点必须在 `NOTICE` 里如实标注。

---

## 三、赛事口径

### 3.1 通用口径：鼓励开源，非硬性

`posts/437204`（赛事作品部署与托管说明）：**「筹备期可私有，评审/路演/赛后推荐切换开源公开」**。【L2，仅得标题及片段】

→ 判断：**鼓励，非硬性**。

### 3.2 硬性开源的反例（不可泛化）

「小X宝黑客松」类赛事要求**项目默认开源**，提交必须含：魔搭作品链接 + **公开代码仓库** + 规范 README；仓库 Public、根目录 LICENSE（**建议 MIT 或 Apache 2.0**）；README 需含背景/用法/部署/示例输入输出/局限/未来规划**六段**；**开源质量占评分 15%**。【L2】

→ **此结论不可泛化到其他赛事。** 不同赛事规则不同。

### 3.3 「提前开源是否失格」

该赛规则明确：**历史项目允许参赛，但必须披露赛前已有部分**，评审重点看比赛期间新增贡献；「同一核心成员、同一代码库视为同一参赛主体」。【L2】

→ **不自动失格，但有披露义务。**
→ 操作含义：README 与创作手记里必须写清「哪些是赛前已有、哪些是比赛期间新增」。**这也是本项目两份创作手记已经做到的事。**

### 3.4 「AI 造游戏」赛（`events/394`）

已取得：主办 **魔搭 / Qoder / 盛趣游戏**；**报名截止 2026-12-01 18:00**；要求「用 AI 创作一款原创游戏，发布到魔搭创空间，让大家点开就能玩」。【L2】

海报索引提到方向含「AI 原生工具与 Agent / NPC 行动与自动测试」。

**【未知 · 关键】** 规则正文未取得。**PlayRaanger 是工具不是游戏，赛道适用性未经官方原文证实。**

→ 提交前必须做的第一件事：**查章程原文，确认工具类作品是否归入「AI 原生工具与 Agent」方向。** 这一项已写进 `EXECUTION-2026-11-11-W1.md` 的 12-01 提交清单，未勾选。

---

## 四、合规边界

### 4.1 《生成式人工智能服务管理暂行办法》

第二条限定「向境内公众提供生成内容的服务」，并明写 **「未向境内公众提供生成式人工智能服务的，不适用本办法」**。CAC 答记者问同义重申。【L1】

PlayRaanger 现状：本地 CLI、无权重、`doctor` 实测 `realModelVerified: false` / `dgxVerified: false` / `modelConfigured: Boolean(env)`、不提供在线推理。【实测】

→ **按条文不适用。**（L1 条文 + L3 适用判断；重大决策建议法务确认，本文不替代法律意见。）

### 4.2 ICP 备案

创空间挂魔搭域名、参赛者不自持域名，通常不需单独备案。【L3 推断】

→ **未找到**魔搭官方对创空间备案责任划分的说明【未知】。不自建域名即可绕开这个问题。

### 4.3 一旦改成在线生成，边界会变

**若 Static 创空间改成接模型 API 在线生成内容，则可能落入第二条**，并视舆论属性触发第十七条安全评估 / 算法备案。

→ **只读报告页同时也是合规最安全形态**。这是选 `static` 的第二个理由（第一个是免算力）。

### 4.4 未找到的官方依据

**未找到**「开源代码需单独做生成式 AI 服务备案」的官方依据。不得据此宣称「不需要备案」，只能说「未找到依据」。

---

## 五、P0 阻断项（发布前必须清零）

### 5.1 `docs/` 会随 git 直接公开 —— 这是真风险

`git ls-files docs/` = **40 个文件被追踪**。【实测】

`grep -rn "hr1[7]3" docs/ --include=*.md` = **11 处 / 6 个文件**（01:20 实测）：

| 文件 | 内容风险 |
|---|---|
| `docs/TESTER-GUIDE.md` | 本机用户名 + 绝对路径 |
| `docs/TROUBLESHOOTING.md` | 同上 |
| `docs/journal/2026-11-17.md` | 同上（**且是未来日期**） |
| `docs/VERIFICATION-2026-11-17.md` | 同上（**且是未来日期**） |
| `docs/PLAN-2026-11-11-T2-schedule.md` | 同上 |
| `docs/EXECUTION-2026-11-11-W1.md` | **自指命中**：验收命令本身含该字符串 |

**另一个高危文件**：`docs/VLM-SERVICE-ACQUISITION.md`

```text
:27  D: 452G 总 / 剩 10.36 GiB
:28  E: 剩 1,749.53 GiB
:29  qwen3:4b / qwen3:8b / bge-m3（均无 vision）
:31  OLLAMA_MODELS → D:\ai_project\Ollama\models；127.0.0.1:11434；OLLAMA_IGPU_ENABLE=0
```

**以及**：`scripts/migrate-ollama-models.ps1:8,21,30,47,51,53,341,372`（E 盘模型路径、`D:\ai_project\Ollama\app\ollama.exe`、`HKCU\Environment`）。

**验收门（注意自指陷阱）**：

```bash
# ✗ 陷阱：把完整字符串直接写进命令，命令文本本身会成为「命中项」，
#    于是这道门永远无法归零。（本项目已实测踩到，本文件最初也踩了 4 处）
# ✓ 做法：模式用字符类打断，命令文本不再构成命中
grep -rn "hr1[7]3" docs/ --include=*.md
```

→ 期望输出：**0 命中**。

→ 本文件在描述该陷阱时**不写出完整字符串**，因此它自己也能通过同一道门。这是可复制的写法。

### 5.2 `runs/` —— 风险定位需更正（重要）

**已完成 2026-11-11 01:20 实测更正**：

```text
.gitignore:3        runs/
git ls-files runs/  0
```

→ **git 路径本来就是安全的。** `git push` 不会带走任何 `runs/` 文件。

**真正的风险在非 git 的上传方式**，它们会整目录拷贝：

- `modelscope upload` / `upload_folder`（整目录）
- `npm pack`
- `docker build` 的 `COPY . .`
- 手工 zip

`runs/` 现状（01:19 实测）：**2451 个文件**（19:00 时为 2186，并发成员仍在产新证据）。内含：

- `runs/l6-1794151435408/frames/after_decoy.png` —— **外部 3D WebGL 游戏画面**，底部带「**UXDC2026 参赛作品**」「本作品含 AI 生成内容 · Codealy AI 共研」→ **第三方素材，无授权不可转公开**
- `runs/asset-closure-*/report.md:10-45` —— RegexRealm 的 **Unity GUID / 场景路径**
- `runs/asset-closure-1794299952185/report.md:3` —— `C:\Users\<用户名>\RegexRealm`
- 本机绝对路径命中 **28 处**

→ **P0 动作不是「把 `runs/` 从 git 移除」（它本来就没被追踪），而是：**

1. **锁定发布方式必须走 git**（创空间本身就是 git 仓库，天然支持）
2. 若必须用 CLI 上传，**显式排除 `runs/`**
3. 另建 `examples/sample-run/`，放**手工挑出的脱敏样例**，让外部能看到「一份报告长什么样」

### 5.3 未来日期文档 —— 14 个

`ls docs/*2026-*.md` 中日期晚于今天（11-11）的：**14 个**（01:19 实测）

```text
FREEZE-2026-11-25.md   FREEZE-2026-11-26.md
VERIFICATION-2026-11-12.md  ...  VERIFICATION-2026-11-24.md（共 12 个）
```

（`docs/` 带日期 md 总数 **33 个**，19:00 时为 26 个 —— 并发成员仍在新增。）

**处理原则：不删除、不篡改历史文件。**

→ 统一加一份 `docs/README-INDEX.md`，声明：**「本目录存在文件名日期晚于当前日期的计划/验收文档，它们是排期模板与预写骨架，不代表对应里程碑已完成。凡未标『已实测』的日期文档一律视为计划，不视为完成记录。」**

→ 同时修 `CHANGELOG.md` 的自相矛盾：`:10` 写 `0.1.0 — 2026-11-26`，`:3` 却称「未发布的 v0.1.0」。

### 5.4 错误码数量口径不符

`V0.1-CAPABILITIES.md:17` 与 `CHANGELOG.md:20` 写 errors **62 条**；实跑 `npm run --silent cli -- errors --json` = **141 条**（基线口径 131）。

→ 发布前以实测值改写，或改为「≥131，随迭代增长」这类不会过期的表述。

### 5.5 治理文件缺 4 项

```text
有  LICENSE  .gitignore  CHANGELOG.md  README.md
缺  NOTICE  CONTRIBUTING.md  CODE_OF_CONDUCT.md  SECURITY.md
```

（01:19 实测）

→ `NOTICE` 必须写清：**依赖许可为宽松许可，但未核全文与传递依赖**；以及**`runs/` 内第三方素材不随本仓库分发**。

### 5.6 版权主体拼写

`LICENSE:3` 写 `PlayRanger`，项目名是 `PlayRaanger`（多一个 a）。

→ 统一为 `PlayRaanger`。同时给根 `package.json` 与 4 个 workspace 补 `"license": "MIT"`。

---

## 六、执行步骤（严格顺序，前一步不绿不进下一步）

### 步骤 0 · 冻结基线（前置条件）

```bash
cd "D:/ai_project/Codex workspace/playranger"
git log -1 --oneline
git status --short | cut -c1-2 | sort | uniq -c
ls packages/runner/src/*.ts | wc -l
npm run typecheck
```

**判读**：条目数与模块数比昨天多 → 有人仍在写；`typecheck` 有 error 行 → 当天第一件事是修它，不叠加新功能。

**当前实测（01:18:02）**：`5549a53` / `24 M + 104 ?? = 128` / 模块 **75** / `typecheck` **红 2 条**（`dashboard.ts:553` TS2741、`identity.ts:142` TS2352，**均在并发成员 25 分钟内改过的文件里**）。

→ **结论：基线未冻结，禁止执行步骤 1 之后的任何写入。** 只做只读与文档。

### 步骤 1 · 补元数据与治理文件

```bash
# 1.1 统一版权拼写
#     LICENSE:3  PlayRanger → PlayRaanger
# 1.2 根 package.json 与 4 个 workspace 补 "license": "MIT"
# 1.3 新建 NOTICE / CONTRIBUTING.md / CODE_OF_CONDUCT.md / SECURITY.md
```

**验收**：

```bash
grep -c '"license"' package.json          # ≥1
grep -n "PlayRanger" LICENSE              # 0 命中
ls NOTICE CONTRIBUTING.md CODE_OF_CONDUCT.md SECURITY.md   # 4 个都在
```

### 步骤 2 · 脱敏

```bash
grep -rn "hr1[7]3" docs/ --include=*.md          # → 0
grep -rn "ai_project\|AI_Project" docs/ scripts/ --include=*.md --include=*.ps1   # → 0
grep -rniE "sk-|ghp_|AKIA|PRIVATE KEY" --include=*.ts --include=*.md . | grep -v node_modules
```

第三条的**预期**：`tests/determinism.test.ts:41`、`tests/patrol-hardening.test.ts:54,57` 三处，**全是测试夹具假串，不是真凭据**（19:00 已核实）。→ 保留，不删，但在 `SECURITY.md` 说明「这些是固定测试夹具」。

### 步骤 3 · 建脱敏样例

新建 `examples/sample-run/`，**只放手工挑出的、可自包含的**产物：一份 `verdict.json`、一份 `report.md`、一份 `build_info.json`。

**不得**直接拷贝 `runs/` 下任何目录（全部含本机路径或第三方素材）。

### 步骤 4 · 建 Static 创空间

```bash
# 4.1 网页端创建创空间，类型选 static
# 4.2 clone（创空间本身是 git 仓库）
git clone https://www.modelscope.cn/studios/<owner>/<name>.git
# 4.3 放入预构建产物：index.html + assets/
# 4.4 提交
```

`ms_deploy.json`（`static` 类型）：

```json
{
  "sdk_type": "static",
  "resource_configuration": "platform/2v-cpu-16g-mem"
}
```

**验收**：匿名访问链接能打开，且页面上**有「局限」段落**。

### 步骤 5 · 建外部公开仓

GitHub 或 Gitee，Public，根目录带 `LICENSE`。README 按六段写（背景/用法/部署/示例输入输出/局限/未来规划）。

**必须保留的诚实表述**（`README.md:36` 原文，**不能删**）：

> 视觉半边未实测……表里的视觉结论是注入的假结论，不是模型产出

这条是主动披露，不是瑕疵。删掉它才是问题。

### 步骤 6 · 可选：MCP / Skills 条目

一行安装说明 + 指回外部仓。这是魔搭对工具类最自然的入口。

**先例**（形态参考，非技术对标）：

- `models/codefuse-ai/TestGPT-7B` + `studios/codefuse-ai/TestGPT-7B-demo` + 外部 GitHub `codefuse-ai/Test-Agent`
- `mcp/servers/@m2rads/limetest` + `github.com/m2rads/limetest`（Playwright snapshot 驱动 + LLM 规划 + headless CI，Apache-2.0）—— **与本项目技术路线最同构**

---

## 七、明确未知清单（不得代推、不得写成事实）

| # | 未知项 | 影响 | 解除方式 |
|---|---|---|---|
| 1 | 创空间创建页「许可证类型」可选枚举 | 决定要不要在创建页再选一次证 | 人工登录 `studios/create` 查看 |
| 2 | `events/394` 规则正文；工具类作品赛道资格 | **决定能不能参赛** | 查章程，或向主办方确认 |
| 3 | 创空间备案责任划分 | 是否需 ICP | 不自建域名即可绕开 |
| 4 | 依赖**传递依赖**的许可全文 | 合规完整性 | `NOTICE` 里如实标「未核」，或跑一次 license 扫描 |
| 5 | 魔搭 `static` 创空间的单文件大小/总容量上限 | 影响产物切分 | 上传时以报错为准，先按 <5MB 设计 |

---

## 八、验收门（发布前逐条打勾）

```text
[ ] git status 干净（工作树 0 条）或不含任何 P0 文件
[ ] npm run typecheck 无 error 行（注意：不能用 | tail 的退出码判断）
[ ] npm test 全过，且记录时点（并发未停时不算数）
[ ] grep -rn "hr1[7]3" docs/ --include=*.md        → 0
[ ] grep -rn "ai_project" docs/ scripts/           → 0
[ ] 根 package.json 有 "license": "MIT"
[ ] LICENSE:3 拼写为 PlayRaanger
[ ] NOTICE / CONTRIBUTING.md / CODE_OF_CONDUCT.md / SECURITY.md 存在且非模板
[ ] examples/sample-run/ 存在，且不含本机用户名 / 不含第三方游戏截图
[ ] runs/ 未被任何打包方式带走（git / upload / docker / zip 四条路径逐一确认）
[ ] docs/README-INDEX.md 已声明「未来日期文档不视为完成记录」
[ ] CHANGELOG 的 0.1.0 日期与「未发布」表述一致
[ ] errors 数量改为实测值或不过期表述
[ ] 创空间页面匿名可访问，且有「局限」段落
[ ] 赛事赛道资格已人工确认（未确认为阻断）
```

---

## 九、一句话总结

**能开源的底气不是「我们做完了」，而是「我们知道自己没做完哪些」。**

这份方案里最难的部分不是技术，是 §5 那六项 —— 它们全都是「公开之后会真的出问题」的东西，而它们**全部可以在一天内清完**。真正的风险是把它们留着、等到评审点开链接的那一刻。
