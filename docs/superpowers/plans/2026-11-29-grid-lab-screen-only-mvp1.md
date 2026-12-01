# Grid Lab Screen-Only MVP1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从本机命令行通过截图和键鼠回放验证 Grid Lab 的宝箱奖励，并输出可复核的证据。

**Architecture:** 纯 TypeScript 回放和判定只接收视觉读数、时间与有界输入接口。Playwright 适配器拥有独立的本地静态服务和浏览器上下文；证据写入器不接触游戏会话。

**Tech Stack:** 仓库已用的 Node.js、TypeScript、Playwright、Vitest；PNG 解码依赖须先说明用途和体积，确认可用后才引入。

**Spec:** [Grid Lab 纯画面测试 MVP1](../specs/2026-11-29-grid-lab-screen-only-mvp1-design.md)

## Global Constraints

- `1440×1050`、设备像素比 `1`、固定浏览器通道与缩放，首版只支持本机授权的 Grid Lab。
- 采样目标 `4 Hz`，至多一个在途截图；帧龄上限 `750 ms`；检查点 `2 s`；运行 `60 s`；总动作 `24`（含准备），每秒至多 `4` 个。
- 玩法判定只看截图；不读 DOM、可访问性树、页面脚本、桥、游戏 API、内存、SDK 或工作台判定区域。身份标签只用于初始化和报告，不喂给判定器。
- 不加载私人浏览器配置，不访问任何线上目标或模型 API，不改游戏逻辑，不规避反作弊。初始只保留 `normal`、`duplicate-reward`、`blocked-route`。
- 现有工作树包含未提交改动；执行前核对冲突范围，不挪动现有改动，不自动暂存或提交。验收原始轮次全保留，不重跑覆盖。

## Review Focus

- 第二次点击漏送但金币未变：Task 1 验证不能通过。
- 换页或取消发生在准备写日志之后：Task 1、3 验证派发前再次核对绑定与取消。
- 帧内容陈旧、缺失、重复，或渲染掉帧：Task 1、2 验证不沿用旧读数。
- 本地页面导航、外发请求或错误构建：Task 3 验证不输入到其他页面，不读取工作区文件。
- 证据缺失、哈希不符、停止异常：Task 3、4 验证不能输出有效通过报告。

### Task 1: 固定用例、动作控制与画面判定

**Files:** 新增 `packages/runner/src/screen-test/contract.ts`、`replay.ts` 和 `tests/screen-test-replay.test.ts`。

**Interfaces:** `parseScreenArgs(args: readonly string[]): ScreenRequest`；`runReplay(target: ScreenTarget, evidence: EvidenceSink, options: ReplayOptions): Promise<ReplayResult>`。`ScreenRequest` 由 `taskId` 和 `fixture` 构成；`ScreenTarget` 只提供绑定检查、`capture`、`dispatch` 与关闭。视觉观测包含来源帧、采集起始时间、绑定、区域、玩家格、计步器、金币和钥匙状态；任意读数可为空。用例准备在浏览器适配层执行，但与玩法共用时钟、输入守卫和动作预算。

- [ ] 先写 `rejects_unknown_task_before_capture`、`rejects_stale_and_repeated_frames`、`cancellation_and_rebinding_block_dispatch`、`stops_at_budget`、`no_ack_cannot_pass`、`reward_once_with_and_without_extra_reward`、`three_processed_blocked_moves_stop`。使用可控时钟与可替换的目标接口，不启动浏览器。测试分别断言零输入、`STOPPED`、`INCONCLUSIVE`、`PASS`、`FAIL/REWARD_REPEATED`、`INCONCLUSIVE/NO_PROGRESS`。
- [ ] 运行 `npm test -- tests/screen-test-replay.test.ts`，确认红灯由接口或预期行为未实现导致。
- [ ] 实现参数和严格动作白名单。冻结路线 `右×5、上、下、交互×2`；每步等待两帧支持同一相关读数。已处理且计步增加 `1` 才检查金币，已处理的移动不等于观察到位移。等待、日志写入和派发之间均检查取消及预算，主页面绑定不合则停。
- [ ] 重跑单测，确认无重复派发、未完成断言保留状态且夹具名不参与玩法判定。

### Task 2: 从截图读出动作所需信号

**Files:** 新增 `packages/runner/src/screen-test/vision.ts`、`packages/runner/src/screen-test/grid-lab-profile.ts`、`tests/screen-test-vision.test.ts` 及所需测试图像夹具。

**Interfaces:** `readGridLabFrame(frame: ScreenFrame, phase: "setup" | "play"): ScreenReading`；`ScreenFrame` 包含 `id`、`binding`、`startedAt`、`width`、`height` 和 PNG 字节；`ScreenReading` 把控件位置及每个读数关联到源帧和裁剪矩形。设置与玩法的裁剪区域分开。

- [ ] 用本地真实截图校准 `1440×1050` 下的画面锚点、计步数字、金币、钥匙提示和点击点。只从截图校准；记录测试浏览器、截图像素尺寸、锚点颜色或模板，优先保留小裁剪，避免把预期成功字样或工作台现成的规则结论带入模板。
- [ ] 先写 `reads_initial_hud_and_player`、`reads_reward_and_tick_crops`、`masked_or_out_of_profile_regions_are_unknown`、`ignores_result_panel_and_fixture_label`，运行 `npm test -- tests/screen-test-vision.test.ts`，确认未实现读数时失败。
- [ ] 实现小区域读取和布局护栏；识别不到锚点、截图坏掉或尺寸不符时置空，不猜值。玩家位置从游戏场景像素得到，不把动作序列预测的位置当成观测。场景选择器只能确认当前可见选项，不依赖浏览器是否把原生下拉弹层截入页面截图。
- [ ] 重跑视觉单测，确认遮挡强制降级、金币 `0/15/30` 可区分且已处理步骤和玩家位移是独立信号。

### Task 3: 本地运行、证据与命令入口

**Files:** 新增 `packages/runner/src/screen-test/browser.ts`、`evidence.ts`、`command.ts`、`tests/screen-test-command.test.ts`；最小修改 `packages/runner/src/cli.ts` 和 `packages/runner/src/usage.ts`。

**Interfaces:** `openGridLab(root: string, signal: AbortSignal): Promise<GridLabTarget>`；`createEvidence(runRoot: string): Promise<EvidenceWriter>`；`runScreenCommand(args: readonly string[], root: string): Promise<number>`。CLI `0` 为通过、`1` 为断言失败、`2` 为证据不足、`3` 为停止或参数错误；只有通过时可以返回 `0`。

- [ ] 先写 `rejects_unknown_and_duplicate_args`、`does_not_open_unregistered_targets`、`blocks_non_fixture_routes`、`invalidates_on_navigation_or_popup`、`stopped_run_preserves_log`、`corrupt_or_missing_evidence_cannot_pass`。运行 `npm test -- tests/screen-test-command.test.ts`，确认红灯。
- [ ] 复用 `npm run build` 的本地构建。由本次运行绑定 `127.0.0.1` 的临时端口，只提供所需静态文件，不提供目录、源码或 API；拒绝越界路径和链接。摘要来自实际服务的受测构建字节。Playwright 启动隔离上下文，阻止非该服务资源、意外页面和导航；首轮固定 Edge 通道。通过可见选择器和有限键鼠动作准备夹具，完成后用截图确认选择与初始画面，移开选择器焦点。全部输入最终由截图绑定和统一守卫控制。
- [ ] 记录 `actions.jsonl` 和必要的裁剪 PNG（包含用于派发与判定的关键帧），通过 SHA-256 校验引用后原子写入 `report.json`。日志要能区分准备、已派发、被拒绝、反馈未知；读写故障或取消关闭上下文和服务，不留下有效 `PASS`。命令入口拒绝所有未登记参数，包括目标 URL、路径或原始坐标。
- [ ] 重跑命令单测和 `npm run typecheck`，确认非浏览器阶段验证通过。

### Task 4: 真实浏览器验收与交付

**Files:** 新增 `tests/e2e/screen-test.spec.ts` 或独立的同等验收脚本；在 `docs/TESTER-GUIDE.md` 增加首轮复跑说明和产物路径。

- [ ] 先写四组真实执行验收，预期正常 `PASS`、重复发奖 `FAIL/REWARD_REPEATED`、测试帧源遮挡末次金币区 `INCONCLUSIVE`、受阻 `INCONCLUSIVE/NO_PROGRESS`；另测一次取消与一次目标丢失。测试专用帧变换不暴露给 CLI。
- [ ] 先各跑一轮定位实际画面和拍摄时序，再独立执行正式四组各 `10` 轮；不替换失败报告。验证运行时只调用浏览器截图与键鼠接口，禁止使用桥、DOM 或旧规则输出作后备。
- [ ] 运行 `npm run build`、`npm test`、原 `tests/e2e/workbench.spec.ts` 和新增端到端测试。记录全量通过数、四组判定数、耗时中位数及 P95、实际帧率、帧龄 P95、报告位置。若浏览器或运行环境阻塞，保留失败证据，明确写为未完成验收。
- [ ] 文档给出 `npm run cli -- screen-test --task "拿到钥匙并验证宝箱只发一次奖励" --fixture normal`，说明退出码、产物和首版不支持的原生窗口、自主规划及跨游戏范围。
