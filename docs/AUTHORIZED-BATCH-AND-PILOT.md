# 批量授权链接巡检与三路径模型对照

实现日期：2026-11-18，Asia/Shanghai。两种模式刻意隔离：远程批量模式只做页面与静态资源巡检；模型试玩模式只访问显式本机测试构建。没有得到权利人授权，不运行第三方游戏。

## 1. 先授权，后执行

工具不会授予法律权限，也不能证明填写授权文件的人就是权利人。操作者必须在工具外核验书面授权，确认授权人有权批准每个目标及其 CDN 资源，并保存原始凭据。计划内只放授权记录编号与授权人代号，不放姓名、联系方式、签字照片、密钥或其他私密材料。

批量授权必须覆盖所有目标：目标 ID、构建、精确 URL、静态资源、预算、授权记录编号、授权人代号、批准时间、到期时间，以及浏览器执行、合成测试数据、无副作用 GET 与指标留存。任一目标缺失、pending、撤销、过期，或计划摘要不匹配，整批不启动。每个目标开始前再次校验全部授权，并受有效期定时取消。

授权哈希是范围绑定，不是电子签名或身份认证。当前没有在线撤销服务、签名证书或企业 IAM；授权文件的副本执行后不会自动接收外部撤销。紧急撤销应取消当前进程。

## 2. 批量导入：不联网，不自动授权

在仓库运行下面的示例，域名是不可用于实测的占位目标：

```powershell
npm run batch -- --import examples/authorized-game-links.txt
```

输出 `runs/batch-import-*/plan.json` 和 `authorization.pending.json`，状态 `imported-not-authorized`。每行一个规范化 HTTPS URL，最多 20 个，不接受重复链接、通配范围、凭据、query/hash、非标准端口及敏感路径。

这不是 CSV 扫描器，不会从页面自动爬取其他游戏。计划默认没有资源授权，不能靠域名下所有路径通配绕过。需要权利人提供精确资源 URL、请求类型与 MIME。

在书面范围内完成计划后，用 `batchDigest(plan)` 计算 `planSha256`，用 `batchDigest(target)` 计算各 grant 的 `targetSha256`。该函数在 `packages/protocol/src/authorized-batch.ts` 导出，算法为规范 JSON 的 SHA-256，不是格式化文件字节的哈希。先定计划，再取得批准；不要对过期批准重算摘要冒充新授权。

最终授权 JSON 结构为：

```json
{
  "version": "authorized-batch-0.1",
  "batchId": "same-as-plan",
  "planSha256": "replace-with-64-lowercase-hex",
  "grants": [{
    "targetId": "game-1",
    "targetSha256": "replace-with-64-lowercase-hex",
    "status": "pending",
    "authorityId": "rights-holder-alias",
    "reference": "written-authorization-record-id",
    "approvedAt": null,
    "expiresAt": null,
    "rightsConfirmed": false,
    "testEnvironment": false,
    "syntheticDataOnly": false,
    "safeGetOnly": false,
    "browserExecution": false,
    "metricsStorage": false
  }]
}
```

## 3. 预检与执行

用生成目录中的真实文件路径替换下面路径。预检不打开浏览器，不解析远程 DNS，不请求模型：

```powershell
npm run batch -- --plan runs/batch-import-ID/plan.json --authorization runs/batch-import-ID/authorization.pending.json --dry-run
```

返回逐目标 gate、`expectedScope` 中计划/目标摘要和最终 approval 摘要。`expectedScope` 可交给权利人核验，但不代表已经批准。只有核验全部授权后，操作者才能把最终 approval 摘要传给 `--approve`：

```powershell
npm run batch -- --plan runs/batch-import-ID/plan.json --authorization runs/batch-import-ID/authorization.pending.json --approve APPROVAL_DIGEST
```

示例的 pending 文件始终阻断；不要只为了运行而改 true。实际执行按目标串行，每个目标内部上游请求串行且最高 5 次/秒，受请求数、字节数和时间预算限制。Ctrl+C 取消。退出 0 表示本轮有限检查没有发现问题或预检完成，不表示游戏无缺陷；退出 2 表示发现问题、阻断或不完整，退出 1 表示非法输入等错误。dry-run 中 gate=false 也不能视为已批准。

响应体按数据块累计字节，超过预算即销毁连接；最后收到的数据块可能导致计数略高于上限，不把应用层上限当作精确网络计费限额。单资源上限 4 MiB，传输失败后不再尝试后续上游请求。输入文件限定在工具工作区内的显式普通 JSON/TXT，不读隐藏目录或凭据路径。

## 4. 远程测试的硬边界

- 不读写第三方游戏源码或配置，不提供删除、补丁、Shell、数据库或任意脚本接口。
- 新建无历史浏览器上下文；不导入个人浏览器、登录、Cookie、认证头或存储状态。
- 只允许精确授权的页面和静态资源 GET；不转发浏览器 Cookie、Referrer 或认证头。POST/表单、XHR/fetch、WebSocket、弹窗、下载、iframe、Worker、Service Worker 和未授权导航受阻断。
- 域名解析中任何答案不是允许的公网 IPv4 就拒绝；连接固定已验证地址，TLS 校验原域名。不跟随重定向，不访问回环/内网/云元数据；IPv6 暂未支持，双栈答案也保守拒绝。
- 浏览器 HTTP(S) 通过拦截后由受限传输填充，未匹配请求不放行；关闭 QUIC、限制 WebRTC 非代理 UDP，并设置不可用代理作为兜底。它不是经过外部审计的系统级网络沙箱，生产部署还应使用独立容器、无私密挂载及网络出口防火墙，不能把浏览器参数当成绝对隔离证明。
- 页面脚本来自被测方，只能在无账户测试会话中执行；CSP sandbox 禁止同源权限/持久存储和表单，可能改变游戏运行条件。服务端 GET 是否有副作用不能靠 HTTP 方法证明，必须由权利人确认测试环境无副作用。
- 响应在内存中供浏览器加载，不保存正文；不保存截图、DOM 文本、请求头、Cookie、响应头原文、日志原文或私密数据，不发送到 LLM/VLM。不能保证权利人错误声明的 URL 不含私密内容，故只允许已经去标识化的合成测试环境。

安全策略可能让依赖 API、WebSocket、WASM fetch、登录或 Worker 的游戏无法完整运行。报告写 `policy-limited` 或 `environment-failure`，不绕过限制，不据此宣布产品本身有缺陷。

## 5. 远程模式实际测什么

检查授权入口能否加载、必要静态资源是否成功且 MIME/非空匹配、Canvas 数量、横向溢出、页面错误计数。每个目标有独立 JSON，批量有汇总、授权校验记录及中文报告；JSON 的 `.sha256` 是文件字节哈希。

报告用语言转述实际 DOM 指标，不声称视觉模型看懂角色、地图或玩法。`inspection-completed` 只是本轮有限检查完成，既不是玩法通过，也不是漏洞扫描或生产缺陷确认。修复建议只给检查范围；改动在游戏所有者的隔离测试构建中另行审批执行。

## 6. 本机三路径：基线与真实 SGLang 对照

```powershell
npm run pilot -- --plan examples/pilot-three-paths.pending.json --dry-run
npm run pilot -- --plan examples/pilot-three-paths.pending.json
```

第一条仅给 Schema 与计划摘要，第二条应报告 `PILOT_AUTHORIZATION_REQUIRED` 和 `MODEL_NOT_CONFIGURED`（若当前无配置），不以替身或夹具充当真实实验。真实运行另需 `--approve PLAN_SHA256`。

真实服务只从环境读取 `PLAYRANGER_MODEL_URL`、`PLAYRANGER_MODEL` 和可选 `PLAYRANGER_API_KEY`；远程推理还需显式 `PLAYRANGER_ALLOW_REMOTE=1` 以及游戏数据共享授权。VLM 现有接口使用 `PLAYRANGER_VISION_MODEL_URL` / `PLAYRANGER_VISION_MODEL`，本次批量巡检不调用它。不要把密钥发进聊天、计划、日志或截图。

游戏所有者在自己的测试构建中接入 `installPilotBridge(host, hooks)`；工具不会自动修改配置或注入伪造的游戏状态。hooks 由所有者实现 `observe` / `reset(pathId)` / `act`，游戏要真正暂停、保留稳定检查点，并声明 RNG 初始种子或不适用。seed 代表初始种子，不是每步 PRNG 内部状态。未受控随机性拒绝比较。

`dataScope.allowedFacts` / `allowedActions` 是允许落盘和送入模型的封闭列表；超范围状态在保存截图/初始状态或调用模型前拒绝。字段白名单无法证明字段值无隐私，所有者仍必须只暴露合成状态；截图也只能来自无私密内容的批准构建。

恰好三条独立路径，各跑 baseline/model；交替顺序、同构建/检查点/初始状态/RNG/规则和每臂预算上限；两臂均关闭三层恢复，以免同时改变多个变量。模型观察 ID 或动作非法即失败，不退回基线。初始状态不同拒绝比较，并保存差异现场。该对照不证明三层恢复增益，恢复效果需后续单独消融。

每臂记录初始状态、完整已确认动作、提交但未确认动作、截图、断言、模型调用审计和 manifest。异常也留证据。模型 usage 缺失则未知，不编费用；预检额外调用单独保存，不混入臂内预算。只有三对探索样本，不宣称统计优越性；规则违例未经独立回放不得称生产缺陷确认。

## 7. 当前推进顺序与缺口

普通回归用 `npm test`，本轮新增的真实浏览器检查单独运行：

```powershell
$env:PLAYRANGER_BROWSER_CHANNEL = 'msedge'
npm run test:browser
```

该命令需要已安装浏览器。远程场景测试使用明确的传输替身，不请求第三方；本机桥测试只访问测试启动的临时本机 HTTP 服务，不算真实客户游戏成绩。

本次完成范围是批量授权门禁、受限链接检查和三路径执行入口/验证，不是解决此前所有五项不足。真实模型/授权游戏实测仍缺输入；原生引擎、物理/联网、生产源码自主修复、新旧账本合并与跨轮恢复另需逐步验收。现有修复配方保持隔离和人审，不给远程模式加源码写权限。

下一步由权利人提供测试游戏/静态资源范围与授权记录，提供不含密钥的模型地址/模型名，先跑一游戏三路径，再针对实际失败补适配。人工对照工时、token 和费用只有实测后才写入收益结论。
