**作品名称：** PlayRanger — AI 游戏试玩与测试 Agent

**参赛方向：** AI 原生游戏工具 / Agent — C「自动试玩与测试 Agent」

**目标特别奖：** 最佳 AI 原生游戏创作工具

**作品试玩链接：** https://www.modelscope.cn/studios/Ash2673/playranger-agent

**演示视频：** 已作为作品静态资源部署。进入公开 Studio 后，在任务控制台点击“播放演示视频”，即可打开作品内播放器观看 `playranger-demo.mp4`（18.80 秒，1280×720，25fps，H.264）。视频由本次公网真实运行录制，保留控制台结构化证据与稳定 3D 体验段，已裁掉平台加载白屏、初始化等待和浏览器关闭尾帧；播放器下方同时提供控制台与大白 3D 两张关键截图。

## 1. 创意与玩法

PlayRanger 是一个把“玩游戏”变成“可复查证据”的自动化试玩与测试 Agent。它不只让模型点击按钮，而是把一次试玩拆成计划、执行、验证、反思、缺陷聚类、回归比较和人工审查门，确保每个结论都能回到具体运行、步骤和产物。

作品包含三条可体验路径：

- **测试工作台**：在可玩的 Grid Lab 夹具中运行测试，发现重复领奖缺陷，并用固定动作复现、正常构建对照回归、视觉几何检查展示“发现—复现—回归”的闭环。
- **任务控制台**：启动真实会话，查看结构化事件、缺陷证据和可下载的已校验 JSON；没有配置真实模型时明确失败，不退回假 AI。
- **大白桌宠与签名 3D**：用真实会话状态驱动颜色与文案，把“检查通过 / 重规划 / 策略更新 / 确认违规 / 证据不足”变成可感知的运行陪伴，而不是伪造“正在思考”的动画。

核心亮点是证据纪律：空跑不算通过；基线违规但本次未复检的规则不算已修复；没有资产台账接地时，视觉结论判为“佐证不了”；修复补丁必须经过验收且保持受保护文件不变，才能进入待人工审查状态。

### 与官方工具方向的对应

本期“AI 造游戏 / 人人都是游戏制作人”是创作主题，不是只允许提交游戏。官方同时设置“AI 原生游戏工具 / Agent”方向，其中 C 类要求读取状态、规划并执行动作，发现并复现真实或预置缺陷，输出初始状态、适用时的随机种子与完整动作序列，并提供结构化状态和动作接口。PlayRanger 以 Grid Lab 的公开预置重复领奖缺陷完成这条链路；默认夹具没有随机源，因此证据包明确写 `seed: null`，不虚构随机种子。对社区外部游戏的浏览器检查只证明可访问性和接口现状，不等于 PlayRanger 已经自动控制这些游戏。

## 2. 创作过程

### 从工具箱到参赛主体

前期我在独立的 Python 工具箱中验证了 L5 反思、真实 VLM 调用、自适应并发和桌宠体验，但参赛主体是 TypeScript monorepo。本轮没有继续堆功能名，而是把已经验证过的能力移植进 PlayRanger，并补上真实运行数字。

### L5 反思层

新增自包含的 `reflect` 模块，完成：

1. 按 `ruleId` 聚类失败断言，记录次数、受影响步骤、动作 ID 与例子。
2. 以缺陷身份对比基线，区分新增、已修复、仍在和未复检。
3. 给出重试建议：确认缺陷应进入修复，预算截断、环境失败和空跑才建议重跑。
4. 输出 `reflect.json`、`reflect.md` 和 SHA-256 sidecar，保证证据可复算。

规则面没有 severity/category 元数据，因此没有编造严重度分级，只报告有依据的次数与步骤。

### 真实 VLM 接入

主体视觉审查首次接入本机 Ollama `qwen2.5vl:7b`，用 Playwright + Edge 捕获 1280×720 真实 grid-game 帧，跑通一次完整结构化审查。过程中修复了两个根因问题：

- iGPU 处理 7B 视觉模型超过原 60 秒硬编码，改为可配置的 `PLAYRANGER_VISION_TIMEOUT_MS`。
- 模型把 bounds 输出为像素，而 schema 要求归一化分数；通过明确系统提示修正契约理解，没有放宽 schema 迁就模型。

真实结果：一次成功调用，耗时 201057 ms，prompt tokens 1785，completion tokens 514，产出 1 个场景、1 个 finding 和 1 个 untested 项。该结果证明真实视觉模型能在主体中跑通并产出结构化审查，但**不证明生产游戏的视觉缺陷发现增益**；那需要授权游戏和等预算对照，尚未完成。

### 大白桌宠与 3D

参考既有 3D 桌宠设计，把签名形象做成 named 桌宠“大白”。three.js@0.180 被本地化到 `public/vendor/`，避免 CDN 不可达导致体验失败。桌宠轮询真实会话历史，按设计语义映射状态色；最新会话为 `DEFECT_CONFIRMED`、violations=1 时，正确显示红色“确认违规 1”。

### 纯截屏视觉 Agent

本轮按《自动化游戏试玩与测试智能体｜技术需求规格》补齐独立于结构化状态桥的纯视觉通道：仅消费 PNG 截屏，使用校准 OCR 与固定场景模板识别钥匙、金币和受阻路线；在短期记忆、状态抽象与防循环之上执行分层计划和重规划，再通过低频、可停止的键盘输入完成任务。感知通道明确禁止读取 DOM、无障碍树、存储、Canvas 对象、游戏脚本 / API、内存、SDK 与 `window.playranger`。

2026-11-30 在真实 Edge 中对本地 Grid Lab 完成三组验收：

| 构建 | 结论 / 退出码 | 真实结果 |
|---|---|---|
| 正常奖励 | `PASS` / 0 | 10 动作、11 帧，两次交互金币保持 15 |
| 重复奖励 | `FAIL` / 1 | 10 动作、11 帧，第二次交互金币 15 → 30，判 `REWARD_REPEATED` |
| 路径受阻 | `INCONCLUSIVE` / 2 | 0 动作、1 帧，判 `BLOCKED_ROUTE` 并停止，不伪造完成 |

三组均为规则规划器，`modelCalls=0`；公开页 `/visual-agent.html` 提供报告、动作记录和 SHA-256 清单。这验证的是纯截屏工程闭环，不是本轮真实 VLM 推理，也不是外部商业游戏控制。OCR / 场景配置仅适配 1440×1050、DPR 1 的 Grid Lab；其他游戏必须重新校准。

### 提交与部署

项目使用八道提交门：typecheck、unit、build、promoted、docs、browser、e2e、fixture。空运行或跳过不计通过，各门前后源码 inventory hash 必须稳定，只有 `engineeringReady:true` 才生成归档。

ModelScope 上传采用同一份最新 TypeScript 源码，正式 Studio 与旧 Python Studio 都替换为当前版本，避免继续展示废弃实现。源码上传后，按 Docker SDK、端口 7860 配置部署。首次构建暴露 nginx `map` 上下文错误，修正为完整主配置；第二次构建暴露在线编辑器内容异常，重新提交本地已验证配置后构建。后续迭代依次修复 iframe 跨站只读导航被误拒、Vite `crossorigin` 静态资源被误拒、`.mjs` MIME 缺失、MP4 MIME 缺失、companion 初始化后 fallback 遮罩不消失以及 JSON / JSONL / Markdown 证据下载 404 的问题。2026-11-30 纯视觉版本先以 `7df9c971` 完成真实部署，再以 `6cd4c098` 部署证据下载修复；真实构建日志确认 `lastCommitId=6cd4c098`、`dockerTag=380901-6cd4c098-2026-11-30-14-40-46`，最终状态为“运行中”。最后的类型修正与创作手记更新以最终部署回执为准。

## 3. 工具应用与体验

- **Qoder：** 用于需求拆解、代码实现、回归测试、敏感信息扫描、提交门禁、ModelScope 页面操作和创作手记整理。最有价值的部分不是“生成代码”，而是把每次修改绑定到可复跑测试和真实运行证据，避免把“应该可以”写成“已验证”。
- **魔搭 API Inference：** 本作品**未使用**。真实 VLM 调用发生在本机 Ollama，未调用托管推理 API。
- **赞其科技 DGX Spark 节点：** 本作品**未使用**，不宣称 DGX Spark 真机验证。官方规则明确，未获得活动算力支持不影响参赛；使用活动节点的团队才需要在手记记录实际部署与体验。
- **华硕 DGX Spark 节点：** 本作品**未使用**。工具 / Agent 方向要求提供核心 AI 推理及相关服务的单台 DGX Spark 部署方案，方案如下：在同一台 DGX Spark 上以 SGLang 或兼容服务暴露文本规划模型，以 Ollama 运行 `qwen2.5vl:7b`，再以 host 网络运行 PlayRanger Docker 容器；设置 `PLAYRANGER_MODEL_URL=http://127.0.0.1:8000/v1`、`PLAYRANGER_MODEL=<实际服务模型名>`、`PLAYRANGER_VISION_MODEL_URL=http://127.0.0.1:11434/v1`、`PLAYRANGER_VISION_MODEL=qwen2.5vl:7b`、`PLAYRANGER_VISION_TIMEOUT_MS=240000`。部署前先执行 `preflight` 核对模型服务、模型名、结构化动作和视觉输入，再运行等预算三路径对照并保存审计。该方案覆盖文本规划与视觉审查两类核心推理，尚未在 DGX Spark 真机执行。
- **其他工具或算力：** Node.js 24、npm workspaces、TypeScript、Vite、Playwright、Vitest、zod、nginx、Ollama `qwen2.5vl:7b`。VLM 实测使用本机 iGPU，单帧完整调用约 201 秒。

关键运行记录与截图已在作品内演示播放器中提供：18.8 秒真实录屏覆盖工作台缺陷发现与复现、控制台结构化证据、大白桌宠状态；播放器下方同时展示控制台证据与会话驱动 3D 两张关键截图。真实 VLM 调用审计与提交门禁报告另见本文证据清单。

## 4. 问题与解决

### nginx `map` 不在 `http` 上下文

首次 Docker 部署失败，日志明确报错：`"map" directive is not allowed here in /app/nginx.conf:1`。根因是把包含 `map` 的片段当作 nginx 主配置加载。修复方式是改成完整主配置：顶层 `events {}`，内部 `http {}` 包住 `map` 和 `server`。

### 在线编辑器内容与本地配置不一致

第二次构建报 `unexpected "}" in /app/nginx.conf:43`。在线编辑器的 UIA 可访问文本只返回可视区域，`…` 是折叠标记，不能据此判断真实文件完整内容。最终改用系统剪贴板把本地已验证配置整段粘贴，提交后用真实构建日志验证，而不是凭编辑器片段猜测。

### 魔搭 iframe 嵌入被跨站防护误判

第三次构建进入“运行中”后，匿名打开 Studio 页面仍看到 `403 Forbidden`。根因是魔搭通过 iframe 嵌入应用，文档导航携带 `Sec-Fetch-Site: cross-site`，被防护统一拒绝。修复为只放行无 Origin 的跨站只读导航，跨站 POST/PUT/PATCH/DELETE 仍拒绝，同源 Origin 校验保持不变；应用写接口仍只信任 nginx 重写后的 loopback Origin。

### Vite 静态资源被 Origin 门误拒

Studio 主文档已返回 200，但控制台脚本和样式全部返回 403，页面只留下空的 `#app`。对比浏览器请求后发现，Vite 为脚本和样式添加了 `crossorigin`，静态资源请求携带与 Host 一致的 Origin；原有 nginx 规则仍把这一来源判为不允许。最终把 Origin 校验限定到 POST/PUT/PATCH/DELETE：只读静态资源允许加载，跨站写请求仍由 nginx 和应用双层拒绝。该修复没有放宽应用 API 的写接口安全模型。

### `.mjs` 模块 MIME 缺失

主文档与控制台恢复后，companion 的 three.js 模块仍加载失败。根因是 nginx 静态 MIME 表没有登记 `.mjs`，浏览器收到错误内容类型后拒绝执行模块。修复方式是显式加入 `.mjs` 的 JavaScript MIME 映射；随后公网核验三个本地化模块均返回 200、正确 MIME 和预期字节数。

### companion 初始化后仍显示 fallback

真实录屏发现，3D canvas 最终已创建，但页面仍显示“3D渲染不可用，显示大白原图”。根因是 4 秒 fallback 定时器先显示遮罩，较慢的模块随后完成初始化时没有隐藏已显示的遮罩。修复方式是在 `window.__three_ok=true` 后立即将 fallback 的 `display` 设为 `none`。修复先以单测复现失败，再验证 14 项定向测试通过，并重新部署、公网复验。最终验收为 `threeOk:true`、`canvases:1`、`fallbackDisplay:"none"`。

### 提交 inventory 遗漏部署配置

发现提交源码清单没有包含 `ms_deploy.json`。先添加回归测试并确认失败，再把该文件加入 inventory，聚焦测试从红转绿。这样提交包不会漏掉 ModelScope 部署契约。

### VLM 超时与 bounds 契约

真实模型第一次超时，第二次输出像素 bounds 导致 schema 校验失败。修复没有采取“放宽校验”或“简单调大默认值”，而是增加可配置超时、明确归一化约定，保持 schema 契约不变。

## 5. 经验总结

可复用的经验有三条：

1. **证据链比功能名更重要。** 每个结论都应能回到 runId、步骤、产物和哈希；空跑、未复检、无工具接地都不能包装成通过。
2. **真实模型问题要修在接口根因。** 超时、schema、上下文和可观测性都是工程问题，不能靠改测试或放宽契约掩盖。
3. **部署失败日志比猜测可靠。** nginx 与模块加载失败都能从真实日志定位；在线编辑器的可视文本不等于完整文件，最终要以构建结果和公网请求验证。

后续想改进的方向：用授权游戏做等预算三路径对照，把 VLM 从“跑通”升级为“有用”的数字；补齐桌宠绿、蓝、橙状态档位的真实会话实测；在 DGX Spark 真机执行单节点方案；继续扩大跨机器和真实客户端适配。

## 6. 最终验证与交付

### 提交门与证据纪律

项目使用八道提交门：typecheck、unit、build、promoted、docs、browser、e2e、fixture。空运行或跳过不计通过，各门前后源码 inventory hash 必须稳定，只有 `engineeringReady:true` 才生成归档。

2026-11-30 一次完整门禁中，unit 1045 项、browser 8 项、e2e 18 项和 fixture 均通过，但 typecheck 暴露了三处纯类型错误：指针联合类型收窄、`VisualPlan` 导入来源和布局哈希字段推断。修正后 typecheck 通过，相关 40 项定向测试通过。最终八门结果以最终 `delivery.json` 为准，不把中途结果写成最终验收。

### 已验证：`6cd4c098` 公网验收（登录态 Edge）

在真实部署镜像 `independent-service:380901-6cd4c098-2026-11-30-14-40-46` 上，用已登录的 Microsoft Edge 进入公开 Studio iframe 实测：

- `/console.html`、`/visual-agent.html`、`/demo.html`、`/companion.html` 四个页面均返回 HTTP 200，`pageErrors=[]`、`badResources=[]`。
- `GET /api/agent/capabilities` 返回 200；重复奖励基线任务到达 `completed / DEFECT_CONFIRMED`，case 查询返回 200。
- 未配置真实模型时，POST `/api/agent/sessions` 返回 HTTP 503、`MODEL_NOT_CONFIGURED`、`mockFallback:false`，没有伪装成 AI 成功。
- 三组视觉证据的报告、清单、动作记录、Markdown 和全部 PNG 帧均返回 200，`visualEvidenceAll200:true`。
- 演示视频实际播放推进，MP4 SHA-256 与本地文件一致；companion 初始化 WebGL，`fallbackDisplay:"none"`。
- 证据文件：`docs/evidence/public-studio-2026-11-30/acceptance-6cd4c098.json` 与 `deployment-6cd4c098.json`；截图同目录上一轮公网验收记录，当前四页截图另存于本地 `runs/public-6cd4c098-*.png`。

**访问边界：** 本次最新镜像的完整 iframe 验收使用登录态 Edge。另一次无登录 Edge 自动化中，ModelScope 的匿名 studio token 为空，未能进入应用 iframe；因此不把“匿名免登录可体验”写成已验证。作品页设置为公开且元数据 `NeedLogin:false`，但实际匿名体验仍受平台 token 机制影响。

### 已验证：社区公开游戏浏览器实测

2026-11-30 使用真实 Chromium 159 与 Playwright 1.65.0，对三款 ModelScope 社区公开游戏完成页面加载、DOM/canvas 操作和动作前后状态记录。三个入口均经 302 跳转后在游戏 iframe 内返回 200；3/3 完成至少一次可见状态变化，`pageerror=0`。

| 公开作品 | 真实动作与状态变化 | 暴露的结构化接口 | PlayRanger 自动控制 |
|---|---|---|---|
| 试玩哨兵 | 点击“跑逻辑断言”，状态从“待命”变为“逻辑断言通过：星域棋”，`results.ataxx.logic={ok:13,bad:0,pass:true}` | `window.__sentinel`：`runLogic/runAlive/runSeedSweep/buildArtifact/results/games` | 未执行 |
| 星域棋 | 开始对局，点击己方棋子与相邻空格；手数 `0→2`，蓝/红棋子 `3/3→3/4`，合法动作 `30→29` | `window.__ax`：`play/state/setDiff/undo/hint/historyLen/hintInfo` | 未执行 |
| 影灯谜 | 点击“提灯入局”和“灯铺大堂—搜查此处”；阶段 `intro→play`，线索 `[]→[clue_beads,clue_wick]` | `window.__yanling.state`：只读状态对象 | 未执行 |

**边界：** 上述动作由研究用 Playwright 脚本执行，不是 PlayRanger 自动试玩。三个游戏 frame 均未提供现有 `window.playranger.observe/act/checkpoint/restore` 桥；因此 PlayRanger 实际自动控制目标数为 **0**，现有适配器预期返回 `blocked / BRIDGE_NOT_FOUND`，不能把本次研究测试写成外部游戏自动控制成功。ModelScope 还将游戏放在跨域 iframe 中，当前 adapter 只检查顶层 `window`，这是后续适配必须解决的工程缺口。

证据：`docs/COMMUNITY-GAME-TESTS-2026-11-30.md`、`docs/community-game-evidence-2026-11-30.json` 与 `docs/evidence/community-games-2026-11-30/`。仅验证首屏、少量动作和接口形状；未做长时间自动试玩、完整通关或跨浏览器兼容性测试。星域棋首次 frame 请求曾 `net::ERR_ABORTED`，重试后成功，未隐藏该不稳定现象。

### 已验证：此前公网任务与证据

在上一轮容器 `20261129-211333` 上通过匿名公网页面验收：

- 启动任务返回 HTTP 202；session `session-c2f9c04d-ed02-47ce-9af9-04b3ee01b2c4`，case `case-620d31c4-7f52-4bcc-a754-400226b359f1`。
- 4 个动作后得到 `DEFECT_CONFIRMED`，违规数为 1；事件含 `case persisted`。
- 报告包含 `chest.reward.once`、结构化状态说明与候选改法 A。
- 可下载 JSON 证据为 22037 字节，含 4 个 steps。
- 未配置模型时，POST `/api/agent/sessions` 按设计返回 HTTP 503：`{"error":"MODEL_NOT_CONFIGURED","mockFallback":false}`；页面明确提示没有回退到其他模型。
- companion 3D 验收：`threeOk:true`、`canvases:1`、`fallbackDisplay:"none"`、桌宠显示“确认违规 1”。
- 跨站写请求返回 403；严格复验结果为 `ok:true`、`pageErrors:[]`、`consoleErrors:[]`。
- 证据文件：`public-evidence/verification.json`。

### 已验证：演示视频

`playranger-demo.mp4` 时长 18.80 秒，1280×720、25fps、H.264 High、yuv420p、无音轨。内容为本次真实公网运行：控制台任务、事件、缺陷证据与下载按钮，随后切入稳定 3D 大白。最终文件已通过抽帧联系表人工检查和 `blackdetect` 检查，无黑段。视频已复制到 `public/playranger-demo.mp4`，静态服务登记 `video/mp4` MIME；最新公网 Edge 实测演示页返回 200、视频返回 200、`duration=18.8`、`1280×720`、`readyState=4` 且 `currentTime` 正常推进。

SHA-256：`2cc0793b2cb5b1b66b13838bb91f0c875eff4ca986247c7b1ab9249188e38379`。

配套关键截图已部署到作品内播放器：控制台证据 `public/assets/demo-console.png` 与会话驱动 3D `public/assets/demo-companion.png`。九宫格抽帧为 `video-contact-sheet-final.jpg`。

### 部分验证与未验证边界

真实 VLM 已在本机完成单次完整结构化调用；未完成授权生产游戏上的等预算增益对照。DGX Spark 单节点方案已写明，但没有在 DGX Spark 真机执行。`6cd4c098` 的四个公网页面、任务 API、证据下载、视频与 WebGL 已在登录态 Edge 验证；匿名免登录体验受平台 token 机制影响，尚未验证。比赛表单最终提交与评审资格以提交回执和主办方审核为准。

### 参赛符合度与硬件奖项判断

| 检查项 | 当前判断 | 依据与边界 |
|---|---|---|
| 官方参赛方向 | 符合 | 本期“AI 造游戏”是主题；工具／Agent 是独立评分方向。本作对应 C「自动试玩与测试 Agent」，目标“最佳 AI 原生游戏创作工具”。 |
| C 类最小闭环 | 在自有 Grid Lab 夹具上符合；外部游戏泛化未验证 | 已提供结构化状态、合法动作、执行事件、缺陷复现、完整动作序列和证据下载；默认夹具无随机源，`seed:null`。社区三款游戏只完成研究脚本实测，PlayRanger 自动控制数为 0。 |
| AI／Agent 能力 | 部分符合 | 本机真实 VLM 单次结构化调用已验证；公网 Studio 未配置文本／视觉模型，未完成等预算三路径增益对照。 |
| 开源与复用 | 符合基础条件 | TypeScript monorepo、LICENSE、协议／SDK／runner／夹具／提交门与 Docker 部署契约已提供；最终公开范围以提交仓库为准。 |
| 公网体验 | 已验证登录态完整体验 | `6cd4c098` 的四个页面、任务 API、证据下载、视频播放与 WebGL 均通过；匿名免登录体验未验证。 |
| DGX Spark | 方案已提供，真机未验证 | 官方对工具／Agent 要求提供单台 DGX Spark 部署方案，没有把真机实测设为所有参赛者的统一前置条件。 |
| 手记、视频与截图 | 已具备 | 本文、作品内 18.8 秒真实录屏、控制台与 3D 大白关键截图、社区实测记录均已准备。 |

官方奖项表中没有名为“硬件类”的独立赛道。与硬件直接相关、且最贴合本作的是“最佳 AI 原生游戏创作工具”：1 名，奖品包含 NVIDIA DGX Spark 1 台、25,000 Qoder Credits、3,000 魔粒值及华硕 ROG 键盘、鼠标。华硕“最佳 AI NPC”特别奖要求 NPC 结合角色记忆与游戏状态自主决策，并通过可校验行动改变游戏进程；仅做对话不符合要求，本作当前不应把该奖作为主目标。赞奇与华硕活动云节点是审核后开放的开发资源，未获得节点不影响参赛；若使用节点，需在手记记录部署内容、应用场景和实际体验。

争取该工具奖的最小补强顺序是：先完成手记发布与官网提交回执；再选择一个公开游戏（星域棋的 `__ax` 最接近）完成 PlayRanger 自己的跨 iframe 状态／动作适配，并输出初始状态、种子和完整动作序列；随后用同一预算跑规则基线、真实文本模型、真实 VLM 三路径对照并公开数字；最后把 DGX Spark 单节点方案整理为可复现命令，若获得活动节点再补真机记录。真机记录能增强说服力，但不是虚构“硬件类”门槛或替代作品闭环的理由。

## 7. 工具与素材来源

- PlayRanger 源码与 ModelScope Studio：https://www.modelscope.cn/studios/Ash2673/playranger-agent
- AI+∞ 开发者创作大赛官方规则：https://mseo-ai-inf.ms.show/
- ModelScope 创空间官方文档：https://www.modelscope.cn/docs/studios
- ModelScope 官方创作手记模板：https://www.modelscope.cn/posts/437860
- three.js：https://github.com/mrdoob/three.js （r180，已本地化到 `public/vendor/`）
- Ollama：https://github.com/ollama/ollama
- Qwen2.5-VL：https://github.com/QwenLM/Qwen2.5-VL
- Playwright：https://github.com/microsoft/playwright
- Vitest：https://github.com/vitest-dev/vitest
- Vite：https://github.com/vitejs/vite
- zod：https://github.com/colinhacks/zod

**证据边界：** 本作品已完成真实 VLM 单帧调用和浏览器功能实测；未完成生产游戏 VLM 增益对照、DGX Spark 真机部署和最终评审资格确认。原始聊天 session 导出不是比赛必交项，另提供脱敏会话摘要作为可选附件。
