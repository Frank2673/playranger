# 2026-11-09 双任务验证记录

日期采用 Asia/Shanghai。JSON 证据使用 UTC，因此 `2026-11-08T16:...Z` 对应北京时间 11 月 9 日。

## 真正运行的命令

0. `npm test`：11 个测试文件、54 项通过；其中模型相关测试均标明替身。
1. `preflight`：blocked / MODEL_NOT_CONFIGURED。
2. `evaluate-model`：blocked，`rows=[]`，没有执行自主发现/恢复实验。
3. `capture-visual`：实际浏览器访问本机 Regex Realm，生成三帧 PNG 和哈希，未调用模型，未按键，未修改游戏。
4. `visual-review`：校验实际 PNG 后因无 VLM 配置阻塞，未生成视觉观察结论。
5. 规则基线 `explore`：四步发现公开夹具的重复奖励。
6. `repair`：新隔离目录中同路径回归、奖励与移动/碰撞/快照/出口检查通过，保护文件哈希不变。
7. `npm run build`：类型检查和生产构建通过。
8. Edge `npm run test:e2e`：4 项通过，原工作台真实输入、原路径复现、对照构建、桌面/移动无溢出、未配置模型和跨站拒绝检查仍通过。

## 本次产物

- 真实服务阻塞记录：`runs/sglang-eval-6250fc59-cf09-42c0-ac94-5cab7129e4e2`。
- 实际画面证据：`runs/visual-692a4d50-9268-4447-9e72-4631831b2621`。
- 未完成视觉报告：该目录下 `review-42b0871c-ce0c-4a7d-821d-79f648fc2441/report.md`。
- 基线缺陷包：`runs/case-1799dcbc-03ce-427c-8c49-eefd37ff968b`。
- 受限修复验证：`runs/repair-555271e9-338b-41d0-ad08-8e890f623adb/verification.json`。

这些 `runs` 产物仅存本地，被 Git 忽略；不是自动公开的文件。截图采集不证明所有材质均已加载，也不等于完成关卡测试。

## 解释限制

模型/视觉报告相关单测使用明确替身，只证明协议和拒绝规则。预检仅验证服务自报的接口，不独立证明 GPU 型号或模型权重真实性。

改动闸门是提案检查，调用者提交的检查结果不是独立执行证据。它不提供真实游戏写入权限，即使全部声明通过也要人工审阅。

原场景没有被本轮重做。防回归只覆盖明确执行的行为和保护文件，不构成所有潜在问题均不存在的保证。

## 排期 11-09：契约审计（当天第二轮，真实执行）

0. `npm run typecheck`：通过。
1. `npm test`：12 个测试文件、**64 项通过**（新增 `tests/oracle.test.ts` 10 项；此前 54 项）。
2. `npm run build`：类型检查 + 生产构建通过（dist 1.32MB / gzip 358KB）。
3. `npm run cli -- doctor`：`protocol` 现取自 `PROTOCOL_VERSION`。
4. `npm run cli -- explore --provider baseline`：`status=DEFECT_CONFIRMED`、4 个动作、`modelCalls=0`，
   产物 `runs/case-3b9dbc58-786f-400b-9bdd-8bfa3f134a14`。
5. `npm run cli -- replay --case <上一步>`：`mode=same-build`、`reproduced=true`、`completed=true`、
   `divergenceIndex=null`、`violations=1`、4 步。
6. `npm run cli -- report --case <同上>`：报告含状态、执行源、动作/断言/违规计数、随机性说明与限制。

新增断言口径（写入报告与 artifact 的 `ruleId`）：

- `transition.rejected.no-mutation`：被拒绝的动作不得改变状态。
- `tick.advances` / `coins.monotonic`：逻辑步恰好 +1；金币不减少。
- `move.position-matches-command` / `move.blocked-keeps-position` / `move.event-present`。
- `action.position-unchanged`：非移动命令不得位移。
- `key.only-at-key-position` / `key.event-present` / `key.never-lost`。
- `exit.requires-key` / `exit.only-at-exit` / `exit.event-present` / `terminated.is-terminal`。
- `chest.reward.first` / `chest.reward.once` / `chest.opened-marked` / `chest.target-known`。

解释限制：这些是**契约不变量**，只证明适配器在协议层自洽；不证明关卡设计正确、不证明视觉与手感，
也不替代真实模型或 VLM 的结果。断言本身经过一次自我修正（钥匙/出口按动作后位置判定），
说明「写断言」也会出错，必须用真实合法路径回归。
