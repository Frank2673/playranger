# 五项缺陷核查与本轮实现

日期：2026-11-13，Asia/Shanghai。范围：PlayRaanger TypeScript 仓库；没有修改 Regex Realm 的源码、美术、配置或资产。

## 1. 先核对代码栈

用户列出的 `vlm_client`、`vision_engine`、`react_loop.py`、`recorder.py`、`api/main.py` 在本项目及当前工作区的定向搜索中没有命中。本仓库是 TypeScript/npm workspaces，不能按另一套 Python 文件清单判定它全是空文件，也不创建第二套重复实现掩盖问题。

如另有 Python 仓库，需要用户指定路径后独立核查；本报告只覆盖当前工具。

| 用户指出的风险 | 本轮核查前的实情 | 本轮具体动作 | 验证边界 |
|---|---|---|---|
| LLM 决策需要真实 API | `model-client.ts` 已有 JSON Schema、动作验证、审计与远程授权 | 增加真实动作后的位置/事件/金币变化反馈，并接控制台任务 | 未配置真实服务，不能称 AI 效果通过 |
| VLM 识别骨架 | `visual-review.ts` 已有图片传输、中文场景/问题/修法 Schema 和引用验证 | 控制台接入已有实际截图包与用户契约，结果持久化，缺模型明确 blocked | 未做真实 VLM 观察；截图语义不能靠单测证明 |
| ReAct 循环空 | `episode.ts` 已有 observe-plan-act-verify 与预算/恢复 | 规划器获得动作结果摘要，不只看到旧计划；任务层有取消与事件 | 是 ReAct 风格有界循环，不保存/展示内部思维链；仍只支持固定状态契约 |
| recorder 骨架 | CLI 已能生成 case 和 journal，但入口不统一 | 新 `SessionRecorder` 提交前写动作、提交后写状态与断言，结束自动出包/回放摘要 | 不支持进程崩溃后自动续跑；journal 能保留中断线索 |
| Web 控制台骨架 | 之前只有夹具工作台和单个开发模型接口 | 新任务控制台、Session API、任务状态/取消/下载、视觉入口；增加独立本地服务器 | 仅本机单用户、一次一个任务，不是云端多租户 SaaS |

默认策略是 `rule-explorer-v1 (not AI)`，不是 Mock AI。HTTP/策略替身仅在测试中使用，不能把其结果写进真实模型成绩。

## 2. 本轮新增文件

- `packages/protocol/src/control.ts`：控制请求/会话视图协议。
- `packages/runner/src/recorder.ts`：统一会话记录与结束打包。
- `packages/runner/src/session-service.ts`：有界单任务控制、状态、取消、证据。
- `packages/runner/src/control-api.ts`：loopback HTTP API，写操作要求同源 Origin。
- `packages/runner/src/control-server.ts`：独立静态控制台 + API 服务器。
- `console.html`、`apps/grid-game/src/console.ts`、`console.css`：实际控制界面。
- `scripts/verify-cycle.ts`：基线发现、十次回放、可信配方回归证据脚本。

没有新增依赖，没有复制 Python 项目，没有修改系统配置，也没有读取凭据文件。

## 3. 怎么运行

开发模式：

```powershell
npm run dev
```

然后访问 `/console.html`。夹具工作台仍在 `/index.html`。它们是同一工具的不同视图，不把 Grid Lab 当客户游戏。

构建后独立服务：

```powershell
npm run build
npm run control
```

独立服务默认绑定 `127.0.0.1:4331`，根路径是任务控制台。可用会话变量 `PLAYRANGER_CONTROL_PORT` 明确选其他端口，不修改系统级环境。

## 4. API 与安全

- GET `/api/agent/capabilities`：只返回配置布尔值，不返回密钥/完整 endpoint。
- POST `/api/agent/sessions`：固定白名单夹具、明确基线/模型和预算，不支持任意路径、URL 或 Shell。
- GET `/api/agent/sessions`、GET `/api/agent/sessions/<id>`：只读当前进程任务状态/有界事件。
- POST `/api/agent/sessions/<id>/cancel`：取消当前任务，不伪造完成。
- GET `/api/agent/cases/<id>`：完整性/构建校验后返回动作/状态与报告。
- GET `/api/agent/visual-inputs`：明确已有截图包，不扫描任意目录。
- POST `/api/agent/visual-review`：只读取获准产物根下截图和 `examples/` 契约；使用独立视觉配置；不改游戏。

写请求同时检查 loopback 来源、Host、Origin、Content-Type 和体积上限。一次一个 session，视觉也限制并发；会话内存历史上限 30，事件保留最后 500 项。原始逐步证据在磁盘，不靠 UI 状态作真值。

控制服务重启后旧会话不重新加载到内存列表；原 case/journal 仍在磁盘，可用 CLI/report/dashboard 读取。当前不支持云端账号、付费、用户权限或任务调度集群，不应暴露公网。

## 5. 旧中断项的处理

上次发现的跨项目问题存在于**固化注册表补入**：普通 runs 已过滤，但 registry 孤立条目仍带入别的项目。

本轮修复：

- 漏斗固化数按项目限制。
- 缺陷链补入注册表同样按项目限制。
- 筛选构建时，注册表没有构建身份就不能凭空归属；仅已命中运行所引用的固化条目可计数。
- 新增“项目过滤不串入另一个项目”和“构建缺身份不补造”的回归。

旧运行和注册表本身不改写。所有数字仍是指定时点、指定范围内的本地记录，不是客户规模。

## 6. 从竞品学什么

沿用 `COMPETITORS-2026-11-11.md` 的已核实产品方向：

- 低接入阻力：先选择明确支持的对象/策略，不要求用户逐条敲 CLI 才能验证。
- 可观察执行：看步骤、状态、取消和证据，不只显示最终 PASS。
- 问题与证据分开：自主发现、原路径回放、可信配方修复、人工审阅明确标记。
- 视觉不越权：读实际截图与用户目标，不能自动生成替代美术风格。

这些不是独家能力，也不证明已达到竞品规模、误报率或真实模型效果。

## 7. 明确未完成

真实 SGLang/VLM 服务与增益实验、任意真实游戏的通用 ReAct 控制、原生客户端适配、浏览器截图与状态动作全程同帧对齐、用户审批后任意代码修复、进程崩溃自动恢复、多租户/计费均未完成。

新的视觉 HTTP 入口只提供模型候选与人审报告，不声称语义绝对正确。缺陷包自动生成仅对当前控制会话所支持的夹具任务成立，外部游戏继续使用已有显式适配/巡检流程。
