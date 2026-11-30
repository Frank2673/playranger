# PlayRanger 社区游戏真实浏览器测试（2026-11-30）

## 测试边界与方法

- 使用项目已有 Playwright 1.65.0 和本机真实 Chromium 159.0.8154.6（headless），视口 1280×720。
- 所有实测均来自真实 Chromium 的页面加载、DOM 点击和 canvas 点击；curl 未替代浏览器交互。
- 三个公开入口均先返回 302，跳到 ModelScope 工作室包装页；游戏实际位于跨域 iframe。短等待时包装页只有加载动画，不能据此判定游戏失败。
- 本次动作由研究用 Playwright 脚本执行，**不是 PlayRanger 自动试玩**。未调用 PlayRanger CLI、未注入桥、未修改页面脚本、未登录账号、未读取 cookie/localStorage/凭证、未修改外部站点、未提交 git。
- 机器可读证据：`D:\ai_project\Codex workspace\playranger\docs\community-game-evidence-2026-11-30.json`。

## 总结论

- 3/3 目标最终成功加载，3/3 目标完成至少一次有可见状态变化的真实交互。
- 三个游戏 frame 均存在自定义结构化接口，但都不满足 PlayRanger 现有的 `window.playranger` 桥契约。
- 三个目标均未发现 `window.playranger`、`window.__game`、通用 `observe/listActions/step/replay`。
- **PlayRanger 实际自动控制目标数：0。** 本次没有运行 PlayRanger 自动试玩；按现有代码与桥探测结果，预期会被判为无桥/blocked，而不是自动执行成功。

## 已验证

### 1. 试玩哨兵

| 项目 | 结果 |
|---|---|
| 请求 URL | `https://wang928596708-ai-game-five.ms.show/sentinel.html` |
| 重定向/最终 URL | `https://www.modelscope.cn/studios/wang928596708/ai-game-five?mode=full&app_path=%2Fsentinel.html` |
| HTTP | 入口 302；ModelScope 最终页 200；游戏 frame 最终 200 |
| 页面标题 | 包装页“AI 造游戏 · 五款参赛作品 · 创空间”；游戏“试玩哨兵 · Playtest Sentinel” |
| 游戏 frame | `https://wang928596708-ai-game-five.ms.show/sentinel.html?t=1795970420143&__theme=light&backend_url=/` |
| 首屏可操作元素 | 声音开关；合成方块、回声搭档、地牢掘进、星域棋、赛博咖啡馆；跑逻辑断言、渲染活性检测、未见种子泛化、全部游戏一键全检、导出 CI 工件 |
| 结构化接口 | `window.__sentinel`；对象键 `runLogic`、`runAlive`、`runSeedSweep`、`buildArtifact`、`results`、`games`；前四项为方法 |
| PlayRanger 桥 | 未发现 `window.playranger`；未发现 `observe/listActions/step/replay` |

真实动作序列：

1. 动作前：默认选中“星域棋”，状态为“待命”，`__sentinel.results = {}`。
2. 点击“跑逻辑断言”，等待完成。
3. 动作后：状态变为“逻辑断言通过：星域棋”；`__sentinel.results.ataxx.logic = { ok: 13, bad: 0, pass: true }`。
4. 嵌套 `harness-ataxx.html` 与 `star-ataxx.html` 均真实加载；游戏 frame 中存在 `window.__ax`，harness frame 本身未发现 PlayRanger 桥。

截图：

- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\sentinel-07-before-verified.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\sentinel-08-logic-complete.png`

诊断：`pageerror = 0`；记录到 ModelScope 登录信息接口 401、外部统计请求连接重置/超时、Permissions Policy 与功能权限警告。完整 40 条控制台记录见汇总 JSON。401 来自未登录的包装页，游戏本身无需登录并成功运行。

### 2. 星域棋（Star Ataxx）

| 项目 | 结果 |
|---|---|
| 请求 URL | `https://wang928596708-ai-game-five.ms.show/star-ataxx.html` |
| 重定向/最终 URL | `https://www.modelscope.cn/studios/wang928596708/ai-game-five?mode=full&app_path=%2Fstar-ataxx.html` |
| HTTP | 入口 302；ModelScope 最终页 200；游戏 frame 最终 200 |
| 页面标题 | 包装页“AI 造游戏 · 五款参赛作品 · 创空间”；游戏“星域棋 · Star Ataxx” |
| 游戏 frame | `https://wang928596708-ai-game-five.ms.show/star-ataxx.html?t=1795970520925&__theme=light&backend_url=/` |
| 首屏可操作元素 | 声音开关；简单/标准/困难；悔棋；AI 提示；560×560 canvas；开始对局 |
| 结构化接口 | `window.__ax`；对象键 `play`、`state`、`setDiff`、`undo`、`hint`、`historyLen`、`hintInfo`，均为方法 |
| `state()` 返回键 | `running`、`turn`、`movesCount`、`diff`、`stale`、`staleLimit`、`endReason`、`board`、`legal`、`my`、`ai` |
| PlayRanger 桥 | 未发现 `window.playranger`；未发现 `observe/listActions/step/replay`；`__ax` 也没有 `reset` 方法 |

真实动作序列：

1. 动作前：开始遮罩显示，蓝/红棋子 2/2，手数 0。此时直接调用 `__ax.state()` 会因游戏未开始而报 `Cannot read properties of undefined (reading 'map')`；这是该接口在未开始状态下的调用错误，不是 Playwright 脚本错误，也未产生 pageerror。
2. 点击“开始对局”：遮罩消失，蓝/红棋子变为 3/3，`running = true`，合法动作 30 项。
3. canvas 点击己方棋子 `(0,0)`，坐标约 `(508,120)`。
4. canvas 点击相邻空格 `(1,0)`，坐标约 `(588,120)`，执行复制并等待 AI 应手。
5. 动作后：手数 `movesCount` 从 0 变为 2；蓝/红棋子从 3/3 变为 3/4；合法动作从 30 变为 29。

截图：

- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\star-ataxx-07-before-verified.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\star-ataxx-08-started.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\star-ataxx-09-piece-selected.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\star-ataxx-10-move-complete.png`

诊断：`pageerror = 0`；17 条控制台记录，包含包装页登录接口 401、外部统计请求连接重置/超时及权限警告。首次加载曾出现游戏 frame `net::ERR_ABORTED`，重试后成功；该不稳定现象保留在证据中。

### 3. 影灯谜

| 项目 | 结果 |
|---|---|
| 请求 URL | `https://guanggan-yanling.ms.show/` |
| 重定向/最终 URL | `https://www.modelscope.cn/studios/guanggan/yanling?mode=full` |
| HTTP | 入口 302；ModelScope 最终页 200；游戏 frame 最终 200 |
| 页面标题 | 包装页“影灯谜 · 创空间”；游戏“影灯谜 · 民国雨夜灯会推理” |
| 游戏 frame | `https://guanggan-yanling.ms.show/?t=1795970546527&__theme=light&backend_url=/` |
| 首屏可操作元素 | 设置；提灯入局 |
| 结构化接口 | `window.__yanling`；唯一对象键 `state`，是对象属性而不是方法；未发现动作方法 |
| `state` 对象键 | `phase`、`seed`、`culpritId`、`clueIds`、`brokenLies`、`trust`、`askCount`；为避免剧透，汇总证据隐去 `culpritId` 的值 |
| PlayRanger 桥 | 未发现 `window.playranger`；未发现 `observe/listActions/step/replay` |

真实动作序列：

1. 动作前：`phase = "intro"`，`clueIds = []`，`trust = 30`，页面显示开场说明与“提灯入局”。
2. 点击“提灯入局”：`phase` 变为 `"play"`，出现地点搜证、物证栏、阿影询问、手账和嫌疑人界面。
3. 点击首个地点“灯铺大堂”的“搜查此处”。
4. 动作后：`clueIds` 从 `[]` 变为 `["clue_beads", "clue_wick"]`，页面物证栏同步出现物证。

截图：

- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\shadow-lantern-07-before-verified.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\shadow-lantern-08-started.png`
- `D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\shadow-lantern-09-searched.png`

诊断：`pageerror = 0`；17 条控制台记录，包含包装页登录接口 401、外部统计请求连接重置/超时及权限警告。首次用 button 角色定位“搜查此处”超时，因为该控件不是 button 角色；改用真实文本节点后成功，未把选择器问题伪装成页面故障。

### 4. 对 PlayRanger 结构化接口适配现状的判断

现有契约证据：

- `D:\ai_project\Codex workspace\playranger\packages\protocol\src\bridge.ts:9-22`：桥名为 `playranger`，方法为 `observe/act/checkpoint/restore`。
- `D:\ai_project\Codex workspace\playranger\packages\runner\src\webgl-adapter.ts:146-175`：给顶层 URL 添加 `playranger=1`，只在顶层 `page` 等待并调用 `window.playranger.observe`。
- `D:\ai_project\Codex workspace\playranger\packages\runner\src\external-session.ts:112-127`：无桥时返回 `blocked / BRIDGE_NOT_FOUND`，不冒充执行。
- `D:\ai_project\Codex workspace\playranger\packages\protocol\src\index.ts:49-62`：Observation 需要 `legalActions`。

实测对照：

1. 三个游戏 frame 都没有 `window.playranger`，因此现有 `WebGlAdapter` 预期无法读取状态或发送动作。
2. ModelScope 将游戏放在跨域 iframe，而当前 adapter 只检查顶层 `window`；即使未来游戏 frame 内提供桥，也需要先解决 frame 选择/跨域访问，不能假定顶层探测能发现。
3. 哨兵的 `__sentinel` 是“运行台”接口，不是通用游戏状态/动作协议；它的成功只代表哨兵自身 harness 跑通。
4. 星域棋的 `__ax` 最接近可适配对象：有 `state()`、合法动作 `legal` 和 `play(fx,fy,tx,ty)`，但方法签名、状态模型与 PlayRanger 的 `Action/Observation/Transition` 不同，且没有 `checkpoint/restore`。
5. 影灯谜的 `__yanling` 只暴露只读状态对象，未暴露动作接口，连“读状态后自动执行”这一半闭环都不具备。

## 部分验证

- ModelScope 包装页加载存在约 10 秒延迟；3.5 秒快照为空白/加载动画，延长等待后才见到游戏。加载稳定性不能仅凭本次成功推断为长期稳定。
- 星域棋首次游戏 frame 请求 `net::ERR_ABORTED`，重试后成功；入口与最终页面 HTTP 200 不等于游戏 frame 每次都稳定。
- 三个目标均只验证了首屏、少量真实动作和接口形状，未做长时间自动试玩、完整通关或跨浏览器兼容性测试。
- 按要求第二目标二选一，本次测试 `star-ataxx.html`；`echo-duet.html` 未测试。

## 未验证

- **PlayRanger 端到端自动试玩未验证**：本次没有调用 PlayRanger 自动控制；基于无桥与顶层 frame 探测逻辑，预期结果为 blocked，而不是成功。
- **checkpoint/restore/replay 闭环未验证**：三个目标均未暴露对应 PlayRanger 方法，无法证明确定性恢复或重放。
- **通用外部游戏适配未验证**：三个自定义接口不足以证明 PlayRanger 已支持任意 ModelScope 游戏。
- **账号态/需要登录的游戏未验证**：本次只测公开免登录内容，未读取凭证或修改账号状态。

## 证据索引

- 汇总 JSON：`D:\ai_project\Codex workspace\playranger\docs\community-game-evidence-2026-11-30.json`
- 最终交互原始记录：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\verified-interactions.json`
- 加载与接口发现：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\loaded-discovery.json`
- 星域棋重试记录：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\star-ataxx-retry-discovery.json`
- 首屏短等待记录：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\initial-discovery.json`
- 可复现测试脚本：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\run-verified-interactions.mjs`
- 汇总 JSON 生成脚本：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\build-community-evidence.mjs`
- 截图目录：`D:\ai_project\Codex workspace\playranger\docs\evidence\community-games-2026-11-30\`
