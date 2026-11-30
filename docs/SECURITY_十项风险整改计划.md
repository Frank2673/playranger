# PlayRanger 十项风险整改计划

更新日期：2026-11-30

## 范围与原则

按用户列出的十项风险顺序整改。不自动提交、推送、部署、改写共享 Git 历史或执行真实支付。证据分为已验证、部分验证、未验证；单元测试、真实本地运行、浏览器运行和外部环境分别标注。

## 验收状态

| 项 | 验收标准 | 状态 |
|---|---|---|
| 明文凭据 | 工作树脱敏；历史只读扫描；服务商轮换步骤可执行 | 代码/文档已完成，服务商轮换未验证 |
| CI shell 注入 | 输入通过环境变量传递，恶意值不执行 | 已验证 |
| CI 吞错 | 保留测试退出码并上传报告 | 已验证 |
| CI 覆盖 | 全套测试与 Chromium 安装进入 CI | 本地已验证，远端矩阵未验证 |
| OAuth | state 一次性绑定；redirect_uri 服务端精确 allowlist | 已验证 |
| 支付 | 官方 SDK 验签；金额/币种/订单校验；事务幂等 | 已验证，真实支付未验证 |
| GameCoding | MIT 与禁商用冲突显著披露，不宣传可商用 | 已验证 |
| MCP/隔离 | 禁止任意命令；Skills 不作安全边界；副本不冒充 OS 沙箱 | 已验证，真实容器未验证 |
| Benchmark | ScreenSpot-Pro 仅单步 grounding；外部分数不冒充实测；夹具/Mock/截图链路分别标注 | 代码与文档已验证（31 项回归）；未运行 ScreenSpot-Pro |
| 授权范围 | 默认拒绝；授权依据、目标、动作权限显式记录；重试/回放/重定向/原生观察与输入均校验 | 本地代码与验证已完成；远端 CI/真机未验证 |

## 当前实施设计

1. 统一授权对象：`basis`（owner/vendor/fixture）、`evidence`、精确 `targets`、`allow_actions`、`allow_reset`、`allow_page_instrumentation`、可选 `allowed_origins`。
2. 授权是责任声明与审计记录，不是所有权或厂商授权的技术证明。无授权、空证据、目标不匹配均拒绝。
3. Web 在加载文档、重定向、iframe、弹窗和 `goto` 前校验；页面插桩需独立权限。
4. 原生适配器在截图、读取 UI 树、输入和重置前校验；Android 必须指定设备与包名，Windows 优先 PID，Linux 禁止未指定窗口的全屏观察，iOS 必须指定 bundle。
5. 控制台与 API 持久化授权快照；worker 执行前再次校验；重试与批次重跑不得丢失或扩大授权。
6. CLI/SDK 显式传授权；仓库自带 fixture 可使用明确的 fixture 授权，不设置全局环境旁路。
7. 文档删除“人类化轨迹/反作弊友好/跑别人的游戏/风险自负”等框定，改为授权测试、确定性输入与审计。

## 验证门槛

- 先写失败测试，再实现。
- 运行授权专项测试、控制台/CLI/浏览器/原生相关测试和完整 pytest。
- 真实本地 API 验证未授权请求被拒绝且不启动浏览器；授权 fixture 请求可执行。
- 浏览器验证若视口不可用，明确标注未验证，不以脚本点击代替。
- 远端 CI、真实设备、真实 OAuth/支付、容器/microVM 与外部游戏授权均保持未验证。

## 2026-11-30 授权范围验证记录

### 已验证

- 完整测试：Windows / Python 3.13 / 本机 Chromium，`pytest tests -q` 得到 **600 passed，0 skipped，75 warnings**；警告为 Starlette/httpx 兼容与 Pillow `getdata` 弃用。
- 真实浏览器 A/B/C Demo E2E：`tests/test_agent_demo_e2e.py` **3 passed**；使用仓库 fixture 的精确 URL 与显式 fixture 授权。
- API 进程内 ASGI 验证：未授权 `/api/v1/tests/start` 返回 **422** 且不创建会话；授权 fixture 请求返回 200，并在 Chromium 中完成 1 步，`execution_mode=real`、`evidence_origin=browser`。该次运行明确禁用外部 LLM 环境变量，规划器为无网络 Mock，不能作为真实 LLM 发现率证据。
- 授权策略与新增授权测试的 scoped Ruff：**All checks passed**；`compileall -q playranger tests` 与 `git diff --check` 通过。全仓 Ruff 仍有既有风格/注解问题，未宣称全仓 lint 全绿。
- 导航路由按 Playwright 的真实 `Route.request` 形状校验并调用 `continue_()`；API 与平台 worker 在创建会话/输出目录或启动浏览器前校验 seed 动作和插桩权限；API 真实模式在进入 ReActLoop 前启动引擎。

### 部分验证

- 原生授权测试使用 fake/monkeypatch，未连接真实 Android、Windows 游戏窗口、Linux 或 iOS 设备。
- 控制台授权表单未做真实浏览器人工操作验证；TestClient 不等于网络服务实测。
- GitHub Action 本地脚本与 Jenkins shell 语法已检查，远端 CI/Jenkins 未执行。

### 未验证

- 远端 CI 矩阵、真实设备、真实 OAuth/支付、容器/microVM、ScreenSpot-Pro 与外部商业游戏。
- 真实 LLM 的通用缺陷发现率、完整 10×3 C 组与 A/B/E 对照实验。
- 服务商侧凭据轮换、共享 Git 历史清理；未自动 commit、push、部署或重写历史。
