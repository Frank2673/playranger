# 创作手记：把工具箱里验证过的能力，搬进参赛主体并跑出真实数字

记录日期：2026-11-29，Asia/Shanghai。作品：PlayRaanger 游戏设计开发自动化试玩与测试 Agent。
本轮主题：把前期在 Python 工具箱（vision-agent）里验证过的机制移植进参赛主体 PlayRanger（TS），
并第一次在主体里跑出真实视觉模型的可用数字；同时把签名形象做成 named 桌宠「大白」。

本文只写本轮真实做过、能复查的事。已验证 / 部分验证 / 未验证分开标注，不把「应该可以」写成「已验证」。

## 一、为什么这一轮做「移植」而不是「再加功能」

前期我在一个独立的 Python 工具箱里把若干机制跑通了：L5 反思（多轮自修正）、真实 VLM 的正增益、
自适应并发、桌宠与签名 3D。但参赛主体是 PlayRanger（TypeScript monorepo），那些能力大多留在工具箱里，
主体本身缺两样最要紧的东西：

1. **AI 能力的硬数字。** 主体的 `provider=model` 走文本 LLM，视觉审查链路虽然实现了，却从未用真实视觉模型跑通过一次完整审查。评委要看的是「AI 真有用」的可复算证据，不是功能名称。
2. **差异化体验面。** 桌宠、签名 3D 这些让人记得住的东西，主体里没有。

所以这一轮的判断是：与其再堆功能名，不如把已经验证过的能力搬进主体，并补上真实数字。
这也符合项目一贯的纪律——完成度以「能复查一次真实执行」为准，不以模块数量为准。

## 二、L5 反思移植：聚类、回归、重试，但不编造严重度

主体的缺陷证据原来散在单次 episode 里，缺一个「把失败归成簇、跨运行比回归、给出要不要重跑」的反思层。
我新增了一个自包含模块 `packages/runner/src/reflect.ts`：

- **聚类**按 `ruleId` 归并失败断言，记次数、受影响步骤、动作 ID 与例子。规则面本身不提供 severity/category 元数据，
  所以我**不编造严重度分级**——只报次数与步骤。这是一条刻意守住的诚实边界：没有的依据不假装有。
- **回归**以 `ruleId` 为缺陷身份，对比基线运行得出新增 / 已修复 / 仍在 / 未复检。
  关键纪律：基线违规但本次检查面没再断言的规则，记 `notRechecked`，**不算「已修复」**。检查面不一致时不硬给回归结论。
- **重试建议**是流程提示而非自动动作：确认缺陷（重跑无意义，应进修复）→ 不建议重跑；
  预算截断 / 环境失败 / 空跑（0 步骤）→ 建议重跑。空跑不判 pass，因为「没跑」不是「通过」。
- **证据落盘** `reflect.json + reflect.md + reflect.sha256`，镜像项目既有的 sidecar 约定，哈希可复算。

接线克制：CLI 加 `reflect` 子命令（经 `readArtifact` 哈希校验读源，陈旧产物正确报 `BUILD_MISMATCH`）；
runs-index 识别 reflect 运行；dashboard 加一张只读反思卡片（每个数字带 runId+字段+sha256 pedigree）。
全量 760 测试通过、`tsc --noEmit` 干净。反思卡片我用内置浏览器真实打开生成的看板核对过渲染，不是只看代码。

## 三、真实 VLM 增益：第一次在主体里跑出数字

这是本轮最实质的一步。主体视觉审查 `visual-review` 用 `modelOptionsFromEnv("vision")` 接视觉模型，
但此前从未真跑通。我把真实 Ollama `qwen2.5vl:7b`（已迁 E 盘库）接上，捕获真实 grid-game 帧（1280×720，Playwright+Edge），
跑完整审查。过程踩了两个真实的坑，都修在根因上：

1. **超时硬编码 60s 太短。** iGPU 跑 7B 视觉模型处理大帧远超 60s，第一次 `MODEL_TIMEOUT`（60086ms）。
   修复：给 `modelOptionsFromEnv` 加可配置 `PLAYRANGER_VISION_TIMEOUT_MS`，而非简单调大默认值。
2. **bounds 用了像素。** 模型真实看懂了画面（玩家/宝箱/钥匙/出口/计数器都描述对），但输出 `bounds:{width:1280,height:720}`，
   而 schema 要求归一化 [0,1] 分数 → `MODEL_SCHEMA_INVALID`。修复：在系统提示里明确 bounds 是归一化分数、不确定用 null。
   我没有改 schema 去迁就模型，而是把约定讲清楚——schema 是契约，不能为了通过而放宽。

修好后的真实数字（一次成功调用，可复算）：

| 项 | 值 |
|---|---|
| 模型 | qwen2.5vl:7b（local-model，Ollama） |
| 状态 | success，finish_reason=stop |
| 耗时 | 201057 ms（约 201s，iGPU） |
| prompt tokens | 1785（含图像） |
| completion tokens | 514 |
| 产出 | 1 scene + 1 finding（design-mismatch）+ 1 untested |
| bounds | 归一化 {x:0.1,y:0.1,width:0.8,height:0.8} |
| X3 互证 | 1 结论 → 佐证不了 1（未提供 asset-ledger，无工具级证据） |

最后一行是诚实纪律的体现：没有资产台账接地时，视觉结论一律判「佐证不了」，不冒充「可立项」。
**这证明真实视觉模型能在主体里跑通并产出结构化审查，但不等于证明了生产游戏的视觉缺陷发现增益**——
那需要授权游戏 + 等预算对照，仍未做。

## 四、大白：把签名形象做成 named 桌宠，参考既有设计而非另起炉灶

用户指定桌宠名叫「大白」，并要求参考 Codex 工作区里的 3D 桌宠设计。我没有凭空新造，而是找到设计依据
`playranger-design-2026-11-08/DESIGN.md` §10.4：白色机器人作品牌视觉/运行状态表达，不挤占证据区；
状态色绿=检查通过 / 蓝=重规划 / 橙=策略更新 / 红=确认违规 / 中性=未执行或证据不足；事件驱动，不模拟虚假「正在思考」。

据此做了 `public/companion.html`（自包含，Vite 原样 serve，避开并行修改中的主控制台文件）：

- **签名 3D 机器人「大白」**：移植程序化建模（白色圆润身体+耳机+眼睛腮红微笑+手柄+街机柜+环绕 PASS 屏+全息对勾）。
  关键工程决策：jsdelivr CDN 在本机不可达，我把 three.js@0.180 **本地化**进 `public/vendor/`（three.module.js + three.core.js + OrbitControls.js），
  离线可渲染。这不是换代理地址，而是把真实库文件内置——符合「URL 必须匹配任务目标、不擅自替换代理」的纪律。
- **桌宠 widget**：招牌图 + 状态灯，轮询真实 `/api/agent/history/sessions`，按设计语义映射状态色
  （running+recoveries>0→橙策略更新；running→蓝重规划；failed/violations>0→红确认违规；completed 无违例→绿检查通过；其余→中性灰）。
  它读真实会话事件，不假装思考。最新会话 DEFECT_CONFIRMED/violations=1 → 正确显示红灯「确认违规 1」。

我用 Playwright+Edge 真实打开页面截图核对：3D 渲染（threeOk=true、canvas=true）、桌宠标签「大白 DABAI」、
状态色与图例都正确，无页面错误。这是浏览器实测，不是「代码看起来对」。

## 五、提交纪律：在 236 处混合改动里剥离出可独立提交的单元

主体工作树当时有 236 处未提交改动（整套功能 + 并行工作交织），`cli.ts` 单文件 diff 达 886 行，远超我约 20 行的 reflect 改动。
直接整文件提交会卷入并行工作。我没有图省事 `git add -A`，而是：

- 核实 `runs-index.ts` 与 `tests/runs-index.test.ts` 的整份 diff 纯属 reflect，可整文件提交；
- 生成核心补丁 `reflect-core.patch`（reflect.ts/tests + runs-index.ts/tests，4 文件），
  用 `git apply --cached --check` 验证可干净应用于 HEAD；
- 提交 `87f18ab`，精确 4 文件 478 行，无并行改动卷入；
- 把交织的接线 hunk（cli/usage/dashboard）整理成 `REFLECT-PATCH-LIST.md` 补丁清单，标明须 `git add -p` 手工挑选，留待批量。

明文核查：reflect 全部文件 + 全仓库高置信密钥扫描零命中；无 .env/.npmrc/credentials 入库；runs/ 已忽略。
上传魔搭是需账号的人工平台动作，`npm run submit` 只在本地跑门禁打包、明示不上传——我没有擅自公开发布。

## 六、证据三档（本轮）

**已验证（附命令/输出）：**
- reflect 模块 + runs-index + dashboard 卡片：全量 760 测试过、tsc 干净；CLI 冒烟 verdict=fail/exit=1、回归 persistent unchanged；看板浏览器实测渲染。
- 真实 VLM 视觉审查：success/201s/1785+514 tokens/1 finding/bounds 归一化/X3 佐证不了 1（model-calls.jsonl 可复算）。
- 大白 companion：Playwright+Edge 截图，3D+桌宠+状态色正确，无错误。
- 核心补丁独立提交 87f18ab（4 文件，apply --check 通过）。

**部分验证：**
- 真实 VLM 跑通一次完整审查（单帧、单 finding）；多帧/多缺陷/授权游戏的增益对照未做。
- 桌宠状态色映射用真实会话验证了「确认违规」一档；其余档位（绿/蓝/橙）逻辑已写但未逐一造对应会话实测。

**未验证（原因与验证方法）：**
- 生产游戏视觉缺陷发现增益：需授权游戏 + 等预算对照（B0–B5），未做。
- 跨机器确定性、物理/联网/原生客户端：超出当前离散回合夹具范围。
- 魔搭平台接收与评审资格：上传是人工平台动作，本文不代表已上传或已通过审核。

## 七、限制与下一步

本轮把「工具箱验证过 → 主体可用 + 真实数字」推进了一格，但仍是原型证据，不是生产成绩。
下一步候选：① 授权游戏 + 等预算三路径对照，把 VLM 增益从「跑通」升级为「有用」的数字；
② 桌宠其余状态档位的真实会话实测；③ 按补丁清单完成接线 hunk 的批量提交，再走魔搭人工上传。

PlayRaanger 是参赛工具；Grid Lab 是测试夹具；Regex Realm 是独立旧游戏，不混算其功能与成果。
真实模型客户端与视觉审查链路本轮已用真实 qwen2.5vl 跑通一次，但授权游戏的等预算对照仍未验收——这句话必须如实写进任何提交材料。