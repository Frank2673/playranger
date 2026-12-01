# PlayRaanger：通用巡检与项目本地保护

实现日期：2026-11-10。工具、测试夹具与外部游戏边界见 `PROJECT-BOUNDARIES.md`。

## 1. 显式巡检计划

先启动工具工作台：

```powershell
npm run dev
```

另一个终端：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL = 'msedge'
npm run cli -- patrol --plan examples/patrol-self-test.json
```

默认示例只检查 PlayRaanger 的工作台，不访问 Regex Realm。支持任意显式本机 Web 页面上的有限白名单交互与断言，不表示可自动适配任意游戏状态、原生客户端或服务端。

开发服务换端口时，可显式加 `--url http://127.0.0.1:4321/` 覆盖计划地址；不会自动猜端口，也不改变项目身份或测试步骤。端到端测试复用该服务可设置会话变量 `PLAYRANGER_TEST_URL`，避免重复启动服务。

先校验再跑：`--dry-run` 不启动浏览器，只解析计划并报告断言条数、固定 wait 合计、预算余量与告警（没有断言、wait 吃光预算、采样窗口过长、开启了报错原文采集、声明了白名单却没有 query、外部游戏只有一条断言）。同时给出 `--url` 覆盖后的最终地址与计划哈希，并在带 `--baseline` 时直接判定基线能不能对照。

退出码：告警**不**置红（提醒不是阻断）；基线不可对照**会**置红，因为真跑一定抛 `PATROL_BASELINE_INCOMPATIBLE` 或 `PATROL_BASELINE_INCOMPLETE`——提前说出来，省掉一次白跑。

计划包括：

- `targetId`：被测项目唯一 ID，不是工具名的别称。
- `targetKind`：`tool-self-test`、`test-fixture` 或 `external-game`。
- `buildLabel`：本次构建标签。当前为用户声明，不是引擎二进制签名。
- `url`：明确本机地址，不允许凭据或 hash；默认也不允许 query。不猜默认旧游戏。
- `urlParams`（可选）：允许出现在 `url` 上的 query 键白名单，最多 8 个。关卡类目标写 `{"url":"http://127.0.0.1:4317/?level=6","urlParams":["level"]}`；未声明的键一律拒绝。
- `viewport`、`readySelector`、`timeoutMs`：明确环境、就绪与总预算。
- `capture`（可选）：`consoleText` / `pageErrorText`。默认只保存错误的规范化指纹；开启后才额外保存**脱敏**摘要（凭据、令牌、邮箱、URL query 全部抹掉，上限 300 字）。开启即表示你授权把该页面自己的报错文本写进本地产物。
- `perf`（可选）：`sampleMs`（500–20000）与 `frameBudgetMs`（1–200）。采样 requestAnimationFrame 间隔与 longtask。
- `actions`：click、有限按键、wait、assert-visible、assert-not-visible、assert-text、assert-count；没有任意 JS 或 Shell。

`assert-count` 轮询到预算截止，未达标时把**实际数量**写进报告；`assert-text` 仍只报是否符合，不回写页面文本。

计划哈希口径：`url` 的机器与端口、`buildLabel` 不参与（那是构建），其余全部参与——包括 `url` 上的 query（那是被测目标）。所以 `?level=6` 的运行不会和 `?level=7` 的基线互相对照。0.1 计划一律没有 query，哈希逐字节不变，既有基线继续有效；示例计划的哈希被 `tests/patrol-hardening.test.ts` 钉住。

0.2 全字段示例（在 0.1 基础上只多出可选键）：

```json
{
  "version": "0.2",
  "targetId": "my-game",
  "targetKind": "external-game",
  "buildLabel": "2026-11-20-a",
  "url": "http://127.0.0.1:5173/?level=6",
  "urlParams": ["level"],
  "viewport": {"width": 1280, "height": 720},
  "readySelector": "#game-root",
  "timeoutMs": 30000,
  "capture": {"consoleText": true, "pageErrorText": false},
  "perf": {"sampleMs": 3000, "frameBudgetMs": 16},
  "actions": [
    {"type": "assert-visible", "selector": "#game-root canvas"},
    {"type": "key", "key": "Enter"},
    {"type": "wait", "ms": 500},
    {"type": "assert-count", "selector": ".hud-item", "equals": 3},
    {"type": "assert-not-visible", "selector": "#fatal-overlay"}
  ]
}
```

先 `--dry-run` 校验，再真跑：

```powershell
npm run cli -- patrol --plan my-plan.json --dry-run
npm run cli -- patrol --plan my-plan.json
```

示例的基线策略会发现预置奖励错误，巡检检查工作台是否如实显示一条违规。这是**工具自身回归**，不能作为真实模型自主发现或外部游戏 QA 成果。

## 2. 实际检查范围

| 检查 | 证据 | 结论边界 |
|---|---|---|
| 交互执行 | 步骤状态与同时间附近截图 | 执行成功不等于玩法正确 |
| 显式断言 | 可见性/精确文本/元素数量是否符合计划 | 只针对这条用户批准的预期 |
| 脚本异常 | pageerror 的错误类指纹 | 不凭它猜源代码位置 |
| 控制台错误 | 按错误类归并的指纹与次数 | 不同类不互相吞掉；含可能的资源派生信息，报告为待核查 |
| 报错原文摘要 | 仅 `capture` 开启时；已脱敏、有界 | 仍是页面自述，不等于根因 |
| 资源失败 | HTTP 状态、路径摘要与扩展名 | 核心资源与可选资源需开发者判断 |
| 横向溢出 | 页面宽度与视口对比 | 有意滚动不自动算产品缺陷 |
| 运行期身份 | canvas 是否存在、WebGL 是否可用、上下文是否丢失、GPU vendor/renderer | 区分「没画出来」与「画出来了但走软件光栅化」。canvas 缺失只在 `targetKind=external-game` 时判红：`test-fixture` 与 `tool-self-test` 可以是任意本机页面，此时 canvas 只是事实，写进报告不判红 |
| 帧时间 | 仅 `perf` 开启时；rAF 间隔 p50/p95/max、卡顿帧、longtask | 软件光栅化下只记录不判红，也不给跨构建结论 |
| 网络策略 | 跨源/WebSocket 被阻止 | 归为环境限制，整体 incomplete，不误判游戏坏 |
| 条目截断 | `coverage.findingsTruncated` 与一条 `FINDINGS_TRUNCATED` 标记 | 上限 200 条；截断后种类数是下限而不是全部 |
| 证据完整性 | JSON 与每张截图哈希 | 只检测修改，不能证明来源可信或防恶意伪造 |
| 资源内容真值 | 仅声明 `resources.required` 时；同源 pathname、Content-Type、body 字节长度 | 只校验响应头与字节长度，不解析资源正文、不判断美术是否正确；命中不等于内容正确 |

**资源内容真值（Response Truth）**：`RESOURCE_HTTP_ERROR` 只看 status ≥ 400，看不见「返回 200、但内容是 HTML 错误页 / MIME 不对 / 空字节」这类静默回退。计划用可选的 `resources.required` 数组声明必需资源，每项含 `path`（同源 URL 的 pathname，精确匹配、不含 query）与 `mime`（期望 Content-Type，比较时剥离 `; charset=...` 参数、大小写不敏感）。只对声明为 required 的路径调用 `response.body()` 取字节长度，正文不写入产物；读取失败记 `CAPTURE_INCOMPLETE`，不假装通过。计划执行完逐条判定：`REQUIRED_RESOURCE_MISSING`（整轮没被请求）、`RESOURCE_TYPE_MISMATCH`（200 但 MIME 不符）、`RESOURCE_EMPTY_BODY`（200 且 MIME 相符但 0 字节）。被同源策略阻止的跨源请求不算产品缺资源。该字段是**可选**的：不声明时 `patrolPlanHash` 逐字节不变，旧基线仍可对照；声明后检查范围变了，哈希改变是正确行为。报告的「资源真值」小节列出 required 条数、命中数与三类异常计数。

**错误类归并**：报错文本先规范化（UUID、长十六进制、时间戳、四位以上数字替换为占位符，空白折叠，截断 200 字），再取 SHA-256 前 12 位当指纹。这样「同一条 404 报了 40 次」合并成一条计 40 次，而「404 和 500」仍是两条——旧实现把所有 `console.error` 记成同一个 location，七种不同的 WebGL 警告会塌缩成一条「发生了 9 次」，开发者拿不到任何可行动信息。

报告表头把两个数分开写：`异常条目 N 条，其中报错类 M 类、原始事件 K 次`。N 是问题种类数，K 才是发生次数，两者不能混读。

至少执行一条明确断言才允许 `checks-passed`。加载、动作或预算失败时列出未执行步骤，不假装全部覆盖。

输出结构：

```text
runs/patrol-.../
  plan.json
  result.json
  result.sha256
  report.md
  frame-000.png
  frame-001.png
```

报告明确写“测了什么、哪里出错、实际和预期、可尝试的两个最小处理方法、各自范围、验收、未知”。几何和日志报告不假装“视觉模型看见了具体角色”；真正的画面语义仍交给 `visual-review` 并标记模型来源。

## 3. 基线对照

```powershell
npm run cli -- patrol --plan examples/patrol-self-test.json --baseline runs/patrol-<actual-id>
```

尖括号必须换为真实目录 ID。

真跑之前可以先只校验基线能不能用：

```powershell
npm run cli -- patrol --plan examples/patrol-self-test.json --baseline runs/patrol-<actual-id> --dry-run
```

要求相同项目 ID、项目类型、视口、就绪选择器、预算与动作计划。允许构建 URL 的机器/端口与标签不同，以便新旧产物对比；URL 上的 query 属于被测目标，不同则拒绝比较。跨项目或覆盖不同会拒绝比较。

- `introduced`：当前看到、基线未看到的异常指纹。
- `persistent`：两次都看到。
- `notObservedThisRun`：这次没再看到，不等于独立确认已修复。

帧时间对照（`comparison.perf`）有三种结果，缺一种就不给结论：

- `not-sampled`：至少一侧没开 `perf`。不能用未采样的那一侧宣称性能无回归。
- `incomparable`：至少一侧是软件光栅化（SwiftShader / llvmpipe / WARP / `vendor=none` 等）。此时量到的是 CPU 光栅化耗时，跨构建不可比；报告会指名是哪一侧。
- `compared`：两侧都在真实 GPU 上采样，给出 `baselineP95Ms`、`currentP95Ms` 与倍数 `ratio`。超过预算才追加 `PERF_REGRESSION`。

不完整基线不能用于“零回归”结论。测试任务之外的存档、联机、真实体验均未覆盖。

## 4. 项目记忆与文档快照

本地保护库在 `.playraanger-local/`，不在 `runs/` 中，也被 Git 忽略。它只读你明确列出的文档，不扫描整个项目，不读取 `.env`、凭据、隐藏路径或二进制资产。

```powershell
npm run cli -- docs-snapshot --project-id playraanger --project-root . --files docs/PROJECT-BOUNDARIES.md
npm run cli -- docs-history --project-id playraanger --project-root .
npm run cli -- project-memory --project-id playraanger --project-root .
```

支持 `.md`、`.txt`、`.rst`、`.adoc`。每文件上限 1MB，一批最多 100 文件、总计 8MB。路径、敏感命名、疑似凭据内容和符号链接拒绝；内容检查属于保守规则，不是完整 DLP，用户仍应只选择有权备份的文档。

每个版本记录文件哈希、体积、父快照与项目身份。身份同时绑定 `projectId` 和规范化项目根路径，重命名/迁移项目后需要显式迁移设计，不静默混用其他项目。

### 恢复已快照的内容

```powershell
npm run cli -- docs-restore-copy --project-id playraanger --project-root . --snapshot snapshot-<actual-uuid>
```

只导出到新的本地恢复目录，不覆盖原文档、不删除当前版本，也不自动把它贴回游戏。恢复前校验对象哈希；损坏即停止。

不能找回第一次快照之前误删的文件。快照在同盘，不能防硬盘损坏、整机丢失、勒索或保护库被删；正式付费产品还需要外部备份导出、恢复演练、容量策略和加密评估。

这不是 Git：没有分支、合并、远端、工作区回滚或二进制资产版本管理。项目记忆是实际工具事件和证据 ID，不是微调，也不把模型建议保存成已确认事实。

### 将巡检结果记入指定项目

```powershell
npm run cli -- patrol --plan examples/patrol-self-test.json --project-id playraanger-workbench --project-root .
npm run cli -- project-memory --project-id playraanger-workbench --project-root .
```

显式项目 ID 必须与计划 targetId 相同。记忆只存这次巡检状态、异常数量和产物 ID，不保存整张截图或猜测根因。未指定项目记忆参数时不会自动关联到任何旧游戏。

## 5. 安全与完成边界

- 默认无账号浏览器上下文，同源网络策略，阻止 WebSocket；依赖外部资源的游戏可能因此不可完整测试，报告必须标 incomplete。
- 只支持浏览器键鼠小路径，不支持实际手机、多手柄或主机认证。
- 不读取或修改外部游戏源码、素材、存档。
- 计划里不能写任意 JS 或 Shell。帧时间采样器由工具在页面脚本之前注入，只读 `requestAnimationFrame` 间隔与 longtask，不注入游戏逻辑、不改游戏状态；计划没声明 `perf` 时不安装采样（包 rAF 本身有开销，不给性能中立的巡检凭空加负担）。`webglcontextlost` 监听始终安装，因为运行期身份与 `perf` 无关。
- 报错原文默认不落盘；只有计划显式开启 `capture` 才保存脱敏摘要，且脱敏发生在写盘之前。工具不外传任何页面文本。
- 没有用后台常驻、系统通知或桌宠窗口监听用户桌面。
- 没有设置定时自动化；一次 `patrol` 是一次有界任务。周期任务需要你明确设定项目、频率与权限。
- 新功能与模型接入独立：无模型也可做确定性巡检，但不能因此宣称 AI/VLM 效果。
- 性能结论有硬件前提：软件光栅化下 `overBudget` 恒为 false，跨构建对照返回 `incomparable`。本机没给浏览器 GPU 不是构建变慢了。
- 哈希不是访问控制；本地权限攻破、并发恶意替换的全面防护不在此版保证范围。

## 6. 桌宠和学习的下一步设计

推荐桌宠只承载五种状态：空闲、运行、发现新问题、阻塞、等待审批。只在新高风险问题、任务结束或需要你决策时提醒；默认不抢焦点，不读全屏、不录音、不运行代码。

学习先做可撤回的项目知识：哪些路线确认过、哪些方案被你拒绝、哪条回归与哪个版本相关。每条带来源、时间、适用构建和过期条件；未知仍是未知。下一轮优先选择高风险历史案例的能力尚未实现，不能仅凭 memory 命令标成“自学习 Agent”。
