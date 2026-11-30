# PlayRaanger Web 共创接入包 v0.1

适用：团队自有、允许自动化的本地测试构建。首版只接两个各自完整的 HTML 文件（内联脚本和样式，图片等用 data URI；单份不超过 16 MiB）。不支持远程地址、联网游戏、登录、原生引擎、需要外部脚本或浏览器常驻存储才能启动的构建。用仓内配色玩法样例验证接口，不把它标成客户项目或完整引擎适配。

## 1. 十分钟内检查样例接入

需要查看或获得本仓工作副本，安装仓库锁定依赖并准备已安装的兼容 Chromium 浏览器。不要求配置模型或启动开发服务器。以下在 `playranger` 根目录执行，Windows 可用已安装的 Edge：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL = "msedge"
New-Item -ItemType Directory -Force runs | Out-Null
$kit = Join-Path "runs" ("web-starter-" + [guid]::NewGuid().ToString("N"))
npm run onboarding -- starter --kit $kit
npm run onboarding -- doctor --kit $kit
$case = npm run --silent onboarding -- capture --kit $kit | ConvertFrom-Json
$case
$bundle = Join-Path $case.directory "evidence.json"
npm run onboarding -- replay --kit $kit --bundle $bundle
```

`starter-created` 只在一个新目录生成 `bad.html`、`good.html`、`plan.json`，不覆盖文件。可直接在浏览器打开生成的两个 HTML 手动玩。`doctor` 返回 `ready` 只代表构建哈希正确、桥可读、三条路径可复位、坏好版初始观测一致且首动作可用，不代表后续动作和规则已验收。`capture` 得到 `verified` 后，`replay` 在新浏览器上下文再次执行并应返回 `reproduced`。

| 样例路径 | 录制动作 | 坏构建 / 修复构建的已知预期 |
|---|---|---|
| `match-signal` | 选蓝 → 提交 | 3/3 通过 / 3/3 通过 |
| `repeat-submit` | 选蓝 → 提交 → 再提交 | 3/3 `score-once` 失败 / 3/3 通过 |
| `restart-round` | 选红 → 重启 → 选蓝 → 提交 | 3/3 通过 / 3/3 通过 |

## 2. 接入另一款游戏

1. 准备专用目录，放 `bad.html`、`good.html` 与 `plan.json`。两个构建必须来自同一授权项目，有各自稳定 `buildId`。可用 `Get-FileHash -Algorithm SHA256` 取实际文件摘要，在 JSON 里写小写。参考生成的样例计划；新项目必须设 `kind: "authorized-game"`，不能冒用 `sample`（runner 检查精确的内置样例范围）。
2. 在测试构建安装现有 [`PilotBridge`](../packages/sdk-web/src/pilot.ts)，或实现相同浏览器接口 `window.__playrangerPilot`。应用继续用自己的状态机，桥只把稳定动作 ID 和允许观察的事实连接到原逻辑。不要把桥打进发布版。
3. 在计划里指定恰好三条不同 `paths`，每条含 `id`、有序 `actions`、最终状态 `checks`、坏版预期失败的规则 ID `expectedBadFailures`。至少一条必须有已知失败；修复版三条都应通过。把预置错误、事故复现和人评三类分开，接入包不会编一个缺陷冒充客户问题。
4. 先不带 `--grant` 执行 `doctor`，取得 `blocked` 输出中的 `scopeSha256`。有具体权利人书面批准后，依下方形状建独立授权记录，再为 `doctor`、`capture`、`replay` 都加 `--grant <授权文件>`。批准绑定项目、双构建摘要、动作和断言；任何一项变化都需要重新批准。没有批准，程序不读取 HTML 或开浏览器。

```json
{
  "status": "pending",
  "reference": "replace-with-record-id",
  "scopeSha256": "replace-with-doctor-scope-sha256",
  "approvedAt": null,
  "expiresAt": null,
  "rightsConfirmed": false,
  "testBuildOnly": false,
  "syntheticDataOnly": false
}
```

这是不可运行的草案。真实授权中 `status` 为 `granted`，三项布尔值在确认后为 `true`，时间使用带时区的 ISO 8601，审批记录 ID 不写人名或凭据。runner 校验范围和有效期，不验证文件签名或证明授权者身份。

### 最小桥契约

| 边界 | 约定 |
|---|---|
| `reset(pathId)` | 加载项目定义的初始检查点、暂停自动推进，返回观测。同一路径在每次运行和两个构建中具有可比较的初态；只允许自有测试构建 |
| `observe()` | 返回 `pilot-0.1` 观测：`projectId`, `buildId`, `observationId`, `checkpointId`, `paused: true`, `rng`, `facts`, `legalActions`, `terminal`。随机性必须是可重置种子或不适用 |
| `act({actionId, expectedObservationId})` | 执行项目已声明的动作，拒绝过期观测；给回动作后的观测，新 `observationId`、同 `checkpointId` |
| `checks` | 设计/QA 填规则 `id`, `fact`, `op`（`eq`、`gte` 或 `lte`）、`value`。缺事实或类型不符记 `unverified`，不变成 `pass` |

具体结构在 [通用协议](../packages/protocol/src/pilot.ts)；此入口只使用该文件的动作、观测与检查形状，不要求模型试玩计划。可从 [配色样例源码](../examples/web-onboarding/signal-sort.html) 看桥如何调用正常游戏逻辑。不要求游戏提供宝箱、坐标、奖励或其他网格字段。首版为语义动作测试，不声称检查真实鼠标、键盘焦点或玩家体验。

## 3. 把缺陷交给另一位同事

`capture` 产生一个新的 `runs/onboarding-capture-*`：

| 文件 | 用途 |
|---|---|
| `evidence.json` | 包含三条固定动作轨迹、各版三次观测摘要、规则判定、构建哈希、浏览器版本和 SHA-256 校验包 |
| `tickets.json` | 机器可读的本地工单草稿，每个已确认失败规则一条，附动作、预期、实际与证据哈希 |
| `tickets.md` | 同一工单的人读版本，供审阅后使用，不会自动提交 |

复跑者无需原操作者机器或服务，但需有本仓运行环境、证据文件、同一计划的两份原始构建和有效授权；证据包不会复制游戏、授权文件、路径或完整观测。记下独立复跑输出 `replay.json`。初态不一致、已知坏版不再失败、好版出现失败、观测漂移或缺判定都会阻止通过；缺授权、哈希不符、读取错误和浏览器故障也不出具成功工单。退出码 `0` 为操作站得住，`2` 为阻断或不可验证，`1` 为输入或执行错误。

浏览器上下文离线，阻止子资源网络请求、WebSocket、服务工作线程、表单和下载；只执行明确受信任的本地测试 HTML。这不是操作系统隔离或安全审计，不能拿来运行从公网下载的未知程序。证据校验可发现误改，不是数字签名。计划会保存约定的预期值，工单和证据会保存实际断言值；共享前检查这些已许可字段，勿放入个人数据、路径或密钥。

## 4. 共创验收与扩展

由项目负责人、接入者和独立复跑者共同填[验收记录](WEB-ONBOARDING-PILOT.md)。样例走通只证明工具链；另一款游戏通过才证明外部接入。第二家独立团队无需改 runner 核心才开放适配模板与贡献入口。持续构建使用、实际续费和维护成本达标后，再决定是否扩引擎、渠道或团队平台。
