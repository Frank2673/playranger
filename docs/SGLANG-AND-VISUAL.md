# SGLang 接入、多模态报告与最小改动约束

日期：2026-11-09，Asia/Shanghai。

## 1. 两条任务与当前边界

1. 接真实 SGLang，验证自主发现与三层恢复，而不是用固定脚本成绩替代。
2. 读取实际游戏画面，按用户意图说明看见了什么、问题在哪里、怎么改、改多大，以及不应改变什么。

本机当前未设置文本/视觉模型环境变量，常用本机 8000/30000 健康接口无服务。上一次设备检查发现 Windows 为 AMD 集显、Docker Engine 未启动，WSL Ubuntu 未装 SGLang/PyTorch；本轮没有安装大型推理依赖、下载权重或改系统配置。未独立验证远端 DGX 是否存在或可用。

本轮发现本机 8170 有 Regex Realm 页面。它与 Grid Lab 测试夹具严格分开。视觉采集不导入测试地图，不自动改任何角色、场景、材质或玩法。

## 2. 接入真实文本模型

需要提供一个用户授权的 SGLang 服务。推荐在已验证 GPU 的主机或 DGX 上部署，使用已批准端口转发暴露为当前机器 loopback。不要因本机没有 NVIDIA GPU 而自动下载数十 GB 权重或安装系统组件。

服务端启动命令形态如下，必须先核实所选硬件、Python、后端版本和模型支持；这是操作者指南，不是本轮已执行结果：

```bash
python -m sglang.launch_server \
  --model-path /path/to/authorized/model \
  --host 127.0.0.1 \
  --port 30000
```

`model-path` 是实际已有权重或经授权下载的标识。禁止把本机/远端凭据写进命令文件和报告。服务不要无认证暴露公网。

本项目终端会话配置：

```powershell
$env:PLAYRANGER_MODEL_URL = 'http://127.0.0.1:30000/v1'
$env:PLAYRANGER_MODEL = '<exact-model-id-returned-by-model-list>'
npm run cli -- preflight
npm run cli -- evaluate-model
```

需要凭据时经 `PLAYRANGER_API_KEY` 环境变量由操作者注入，不要把值发到聊天、日志或提交。远程 HTTPS 模式需要显式 `PLAYRANGER_ALLOW_REMOTE=1`，不会自动切换云端。

对支持该模板参数的 Qwen 部署，可设置 `PLAYRANGER_DISABLE_THINKING=1`；这只发送 `chat_template_kwargs.enable_thinking=false`，不是任意模型的通用开关。默认不发送。

### 预检做什么

- 验证 URL 与数据发送策略。
- `/health` 必须可访问。
- `/v1/models` 必须包含精确请求的模型，不自动选择另一个。
- 查询 `/get_model_info`，404 时尝试 `/model_info`，只检查必要的生成模型字段，不输出原始响应。
- 执行一个真实结构化动作烟测。
- 后端只能标记 `sglang-native-api-reported`，硬件仍为 `not_verified`，因为 HTTP 元数据不是硬件证明。

没有服务、需要认证或返回错误时停止，不使用基线/HTTP 替身/预录回答替代。

### 对照怎么做

`evaluate-model` 默认计划两个夹具，各四模式、每模式一次，共最多八个启动案例：

- 无恢复。
- L1。
- L1 + L2。
- L1 + L2 + L3。

每案例总动作、调用与时间预算相同。L3 最多两轮，第一轮预留部分预算，轮次分别保存；它与单轮调度不同，因此不能简单把差异都解释为“反思”的因果效果。重复次数可用 `--repeats 2` 或 `3`，但先确认推理资源与等待预算。

没有自然触发某层，就写未观察到，不人为制造错误后冒充自然效果。调用审计保存请求 ID、请求/响应模型、耗时、token 计数及错误码，不保存认证头、服务原始错误或内部思维链。

输出在 `runs/sglang-eval-...`，包括预登记协议、预检、全部启动/结果、各轮缺陷包和报告。缺配置时输出 0 个实验结果，退出码非零。

## 3. 对真实游戏采集画面

先选择真实游戏地址，不使用默认样例替代：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL = 'msedge'
npm run cli -- capture-visual --url http://127.0.0.1:8170/ --ready canvas --actions examples/visual-capture-actions.json
```

示例动作文件仅等待两次 5 秒，不按键，不触发游戏玩法。输出首帧和两次等待后的画面。`--ready canvas` 只表示画布可见，不保证关卡、模型和材质都加载完；报告必须区分加载画面与实际玩法画面。

若需实际操作，用独立 JSON 声明键盘动作与等待时长，最大 11 个动作；支持有限按键白名单和 `key: null` 仅等待。当前不是任意脚本或鼠标控制引擎。

采集用独立、无账号浏览器上下文，只允许页面同源请求，阻止外部资源、WebSocket 和下载。若真实游戏依赖外部资源，阻止本身可能改变画面，因此不能据此宣称产品资源缺失；应先在测试环境正确部署同源资源或单独设计获准资源白名单，再重新采集。没有 silently allow-all 开关。

输出：

```text
runs/visual-.../
  visual-evidence.json
  frame-000.png
  frame-001.png
  frame-002.png
  capture-notes.json
```

证据记录真实采集时序、动作、PNG 哈希，不存 cookie、账号或完整页面存储。首版不提供从任意目录读取图片的模型工具；自有证据包和获准参考图需要放在项目产物根内。

## 4. 按用户意图生成中文视觉报告

先编辑自己的设计契约，不把 `examples/design-contract.json` 当成已批准方向。模板默认 `needs-user-confirmation`，明确拒绝擅自方块化，但不替用户决定水墨、写实或任何其他正向风格。

契约必须说明：

- 实际希望的体验与视觉特征。
- 不要做什么。
- 原本正常且必须保留的角色、构图、材质和玩法。
- 本次允许改哪些文件，最多多少文件和保守行数。
- 已通过参考图的 ID/哈希及描述；没有参考图时明确没有。
- 原缺陷、相邻功能、输入、碰撞、奖励、存档和视觉保留的验收范围。

配置单独的视觉模型，不能假定文本模型能读图：

```powershell
$env:PLAYRANGER_VISION_MODEL_URL = 'http://127.0.0.1:30001/v1'
$env:PLAYRANGER_VISION_MODEL = '<actual-served-vision-model>'
npm run cli -- visual-review --case runs/visual-<actual-id> --contract examples/design-contract.json --asset-ledger runs/asset-truth-<actual-id>
```

视觉密钥仅从 `PLAYRANGER_VISION_API_KEY` 取值。视觉请求将发送选择的截图及契约，必须保证数据有权发送。请求使用 `image_url` 的 PNG data URL，内容中混合文本和图片。

生成的报告包括：

1. **实际看到什么**：逐帧描述角色、地图、材质、界面；仅限图片可见内容。
2. **哪里有问题**：证据帧和归一化区域，不可靠时不伪造坐标。
3. **为何认为不对**：对照用户契约，不是“方块天生不好”或模型自己的偏好。
4. **可能原因**：与观察分开，截图不能确认导入错误、材质丢失或代码根因。
5. **怎么改**：最小修正及更小替代，不直接整场重做。
6. **改多大**：局部参数 / 单素材 / 单组件 / 多组件，授权文件和预算上限，不编造工作量。
7. **为何契合**：保留既有设计目标，不强加新风格。
8. **不能破坏什么与怎么验收**：保留项和可执行检查。
9. **未知与未测**：单帧不能证明交互、碰撞、存档或全部玩法正确。

程序验证帧引用、场景覆盖、区域、授权文件和保留项，拒绝虚构帧、越权路径和遗漏保留项。这个结构校验不能证明描述语义绝对真实；所有视觉结果仍为待人工复核候选，自动确认缺陷数为 0，自动修改为 false。

没配置 VLM 就生成“未完成”报告，不用 DOM 几何检查冒充看过图片。

### 4.1 视觉互证（X3）：模型说的 × 工具查到的

实现与实测日期：2026-11-10。设计出处见 `DESIGN-2026-11-10-T3-asset-truth-blast-radius.md` §11.1（X3）与 §11 的幻觉数据（POPE yes 偏置约 99%、物体幻觉 30–50%、LLaVA-1.5-7B 的 CHAIRs≈0.37，等级 L3）。

**要解决的问题**：VLM 会「看见」不存在的东西。模型说「这里缺美术」，可能只是它没看见；照着改就是用户说的「改了一个问题新问题又出现了」。

**规则**：一条视觉结论只有在**工具级证据独立支持**时才允许立项。三值，与 C8 同一套诚实纪律：

| 判定 | 含义 | 能立项吗 |
|---|---|---|
| `FILED` | 有工具级证据独立支持 | 可以立项；仍是待人工复核的候选，**不是确认缺陷** |
| `UNVERIFIED` | 佐证不了 | 不立项；**也不等于画面没问题** |
| `CONFLICT` | 工具级证据与结论相反 | 不立项；两边并排展示，交人裁决 |

佐证只认**显式键匹配**：结论必须点名 `objectId`，模型只能从提示里给出的封闭词表 `objectVocabulary`（来自 C8 台账的行）中选，说不出就留空；该 id 还必须落在工具证据的对象集合里。不做文本相似度、不做语义猜测、**不用 `bounds`** —— 没有 T2 屏幕接地，坐标不能当证据。全局事实（`objectId = "*"`，例如同 key 二次注册）也不替任何结论背书，因为结论必须点名对象。

哪一类结论能被哪条道佐证是写死的表，不临时推断：

| 结论类别 | 可佐证的道 | 可佐证的码 |
|---|---|---|
| `missing-asset` | asset | C8 的 8 类契约违反 + `DUPLICATE_TEXTURE_KEY` |
| `design-mismatch` | asset / assertion | `PRIMITIVE_DECLARATION_MISMATCH`、`ASSET_DEGRADED`、`PATROL_ASSERTION_MISMATCH` |
| `layout` | （无） | 需要 T2 屏幕接地；接地道已停 → 一律 `UNVERIFIED` |
| `interaction` | assertion | `PATROL_ASSERTION_MISMATCH` |
| `other` | （无） | 一律 `UNVERIFIED` |

用法（先有台账，再有视觉结论）：

```powershell
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json
npm run cli -- visual-review --case runs/visual-<actual-id> --contract examples/design-contract.json --asset-ledger runs/asset-truth-<actual-id>
```

台账在**调模型之前**读：哈希不符当场 `ASSET_LEDGER_HASH_MISMATCH` 退出，不白烧一次模型调用。不给 `--asset-ledger` 就没有任何工具级证据，所有结论一律判 `UNVERIFIED`，CLI 会把这句话明说出来，不静默。

产物新增 `cross-check.json`，`report.md` 末尾追加「视觉互证（X3）」段；视觉报告本身也新增一行「点名对象」。X3 自身模型调用 0、确认缺陷数 0，都是写死的字面量而不是运行时统计。模型被 block 时不产出 `cross-check.json` —— 没有视觉结论就没有可互证的条目，不拿工具证据编一条出来。

#### 实测结果

**已验证**（命令：`npx vitest run tests/cross-check.test.ts`，27 passed / 43ms）：X3 的门对**真实 C8 台账**跑通 —— 台账由 `examples/asset-contract-grid-game.json` 扫 `apps/grid-game/src/scene.ts` 得到，6 行判定，不是手写的假台账。注入 7 条视觉结论：

| 注入的结论 | 判定 | 理由码 |
|---|---|---|
| 「画面里有一条龙缺贴图」，点名 `dragon` | UNVERIFIED | `OBJECT_NOT_IN_TOOL_EVIDENCE` |
| 「某处缺美术」，不点名 | UNVERIFIED | `NO_SUBJECT_DECLARED` |
| 「主角站偏了」（`layout`） | UNVERIFIED | `NO_TOOL_LANE_FOR_CATEGORY` |
| 「点击没反应」（`interaction`，本次没有断言证据） | UNVERIFIED | `NO_CORROBORATING_FACT` |
| 「整体观感不对」（`other`） | UNVERIFIED | `NO_TOOL_LANE_FOR_CATEGORY` |
| 「出口是一整块圆角纯色方块」，点名 `exit` | **FILED** | `CORROBORATED`：台账同一行判 `PRIMITIVE_INSTEAD_OF_ART`，定位到 `apps/grid-game/src/scene.ts` 的具体行 |
| 「地面是棋盘格方块，缺美术」，点名 `tile` | **CONFLICT** | `CONTRADICTED_BY_TOOL_EVIDENCE`：契约声明 `primitive-by-design` |

验收判据是「注入 5 条假结论全部拦为 `UNVERIFIED`」：实测 5 条全部拦下，0 条立项。

最后一条正是用户的立场：棋盘格底纹是**人**在契约里声明的设计意图。模型说「这是方块，要修」时，X3 不帮着改，而是判冲突并写明「若契约声明这里就是图元，那么『这是方块』是设计意图不是缺陷；由人裁决，工具不代做美术决定」。同一份报告里模型原话与工具事实并排留着，不择一。

另外两条已验证的边界：台账属于别的项目 → `EVIDENCE_TARGET_MISMATCH`（不能拿 A 项目的证据佐证 B 项目的画面）；台账行是 `EXISTENCE_UNVERIFIED` → 既不支持也不反驳，仍判 `UNVERIFIED`（「查不了」不能当成反驳模型的证据）。

CLI 侧已验证：篡改过的台账在调模型之前就抛 `ASSET_LEDGER_HASH_MISMATCH` 并退出 1；未配置视觉模型时仍走原来的 blocked 分支（只写 `contract.json` + 「视觉测试未完成」报告，退出 1）。

**未验证**：视觉半边。本机没有可用的 VLM（SGLang 装不起来，Ollama 现有三个模型都不带 vision，详见 `VLM-SERVICE-ACQUISITION.md`），所以上表里的视觉结论是**注入的假结论，不是模型产出**。「真模型会按封闭词表点名 `objectId`」这一条目前只由提示词与 schema 约束，没有真模型输出作证。拿到 VLM 后要重跑一次带 `--asset-ledger` 的 `visual-review`，并核对 `review.json` 里每条 finding 的 `subjectIds` 是否都落在词表内 —— 出现词表外的 id 就是模型在编对象，X3 会拦，但提示词也该收紧。

## 5. 防止“一改全是新问题”

`check-change` 是提案闸门，不是自动写文件工具：

```powershell
npm run cli -- check-change --contract examples/design-contract.json --proposal examples/my-change-proposal.json
```

提案数据形态：

```json
{
  "changes": [
    {"path": "authorized/file.ts", "before": "actual previous content", "after": "proposed content"}
  ],
  "checks": [
    {"id": "original-defect", "before": "fail", "after": "pass"},
    {"id": "input", "before": "pass", "after": "pass"}
  ]
}
```

示例不是实际提案，也不是独立执行结果。只传入上述两条检查会因模板还有其他必需检查而被阻止。

闸门拒绝：

- 用户方向未确认。
- 超授权文件、保护文件变化、超文件/行数预算。
- 已通过检查变为 fail 或 not-run。
- 必需检查没跑、重复报告、缺失结果。

传入的 checks 是调用者声明，不是自动证明；即使全过也只得到 `checks-passed-pending-human-review`，不能触发真实游戏写入。用户审批不等于模型填一个 approved 字段。

原有可信配方修复也已增加同路径后的移动、碰撞、快照恢复、出口行为检查，并比较原角色/地图渲染、样式、SVG、规则与源码哈希保持不变。该检查只覆盖明确列出的样例范围，不保证其他未知模块无回归，不宣称已经完成真实游戏风格验收。

建议实际开发按“复现一次 -> 冻结正常基线 -> 单问题小改 -> 原缺陷 + 相邻功能 + 视觉保留 -> 人工审阅”推进。改两次仍无证据改善就停止扩大改动，回到诊断；不要用连续重做掩盖不知道根因。

## 6. 官方接口核对与限制

本轮核对 SGLang 官方结构化输出和多模态接口说明，采用 JSON Schema 与 `image_url` 组合；不同服务版本支持度仍由预检和真实请求确认：

- `https://docs.sglang.ai/advanced_features/structured_outputs.html`
- `https://docs.sglang.ai/basic_usage/openai_api_vision.html`
- `https://docs.sglang.ai/basic_usage/send_request.html`

这些文档只支持接口设计，不证明当前机器已有服务或模型结论正确。没有真实服务，就没有可报告的自主发现率、恢复增益或视觉观察成果。
