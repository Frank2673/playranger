# PlayRanger

> 给游戏测试员装三层脑子，越错越聪明。

**PlayRanger** 是一个 AI 原生游戏自动化测试 Agent，采用「**双引擎 + 三层自修正**」架构，支持可插拔的云端或本地 LLM/VLM；DGX Spark 是可选部署目标，并非已验证的固定运行环境。

它不是固定脚本回放，而是按目标循环执行：**读状态 → 想一步 → 走一步 → 验证对不对 → 不对就改 → 改不通就反思 → 再试一轮。**

> 授权范围：仅可对自有、厂商书面授权或仓库 fixture 的游戏执行自动化；禁止未授权商业游戏、平台账号及反作弊绕过。无需登录、开源/MIT、内测或限速均不等于自动化授权。授权声明是责任与审计记录，不是技术证明。

## 架构

```
                    ┌─────────────────────────────┐
                    │  大脑（DGX Spark 推理层）     │
                    │  LLM Planner  +  VLM Inspector│
                    └──────────┬───────────┬───────┘
                               │           │
              ┌────────────────▼──┐      ┌─▼──────────────────┐
              │ 引擎A·试玩引擎       │      │ 引擎B·视觉引擎       │
              │ 读状态→规划→执行      │      │ 截图→VLM判异常       │
              └──────────┬─────────┘      └─┬──────────────────┘
                         │                    │
            ┌────────────▼────────────────────▼───────────┐
            │          三层自修正（Agent 核心）             │
            │  L1 动作合法性修正 → 点不到/换定位/重试       │
            │  L2 路径重规划修正 → 死路/卡关→换走法         │
            │  L3 策略反思修正 → 整轮失败→总结原因→再跑     │
            └──────────────────────┬───────────────────────┘
                                   │
      ┌──────────────────┬─────────┼─────────────┐
      │                  │         │             │
  自动测试          自动调参    关卡生成验证    UI爆框检测
```

## 快速开始

### 方式一：试玩测试控制台（推荐，参赛演示）

```bash
# 1. 安装
pip install -r requirements.txt

# 2. 指定本机浏览器（没有执行 playwright install 时）
#    Windows PowerShell:
$env:PLAYWRIGHT_CHROMIUM_PATH="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

# 3. 启动
playranger server --port 8000
# 或 python -m playranger.api.main

# 4. 打开 http://127.0.0.1:8000/app/
#    - 第一个注册的账号自动成为管理员
#    - 新建任务填入游戏 URL 或本地 HTML 路径
#    - 控制台会显示内存、建议并发、任务队列、逐步轨迹与缺陷
```

控制台能力：

- 账号注册 / 登录 / 退出，首位用户管理员，SQLite 持久化；
- 按可用内存自动计算建议并发，可在 1-8 之间随时扩缩；
- 暂停 / 恢复调度、单任务停止、任务重跑、全部停止；
- 任务看板实时显示状态、步数、缺陷数；详情页展示逐步动作与验证结果；
- 缺陷审查：证据包、源码定位、修复 patch、`git apply --check` 与沙箱验证；
- 实时事件流，团队可按 `since_id` 增量审查；
- 无头模式 rAF 被节流时自动切 CDP Performance 指标兜底（不伪造 FPS）。

安全边界：修复只在 `output/fix_sandbox/` 副本中应用，原始源码只做只读校验；
源码目录需在 `PLAYRANGER_WORKSPACE_ROOTS` 白名单内。该副本不是 OS 安全沙箱。

本地模式边界：执行与产物默认保存在本机；启用云端 LLM/VLM 时会发送提示词，视觉请求还会发送截图/图像。

### 方式二：命令行

```bash
# 安装
pip install -e .
playwright install chromium

# 配置
cp .env.example .env
# 编辑 .env，填入你的 API Key 或 DGX Spark 地址

# 跑冒烟测试
pytest tests/ -v
```

### 常用环境变量

控制台的批次历史支持正则搜索，执行时有超时与截断保护，可用环境变量调整（进程启动前设置，导入时读取）：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PLAYRANGER_REGEX_BUDGET` | `2.0` | 单次正则查询的时间预算（秒），超预算返回 400 |
| `PLAYRANGER_REGEX_LIMIT` | `512` | 被匹配文本的截断长度（字符），超长部分不参与匹配 |

取值非法或 ≤0 时回退默认值。

## 多端支持（WebGL / Android / Windows / Linux / iOS）

> 先说实话：**不是「什么游戏都能测」**。完整矩阵与限制见
> [docs/COMPATIBILITY_多端支持矩阵.md](docs/COMPATIBILITY_多端支持矩阵.md)。

| 目标 | 适配器 | 宿主 | 状态 |
|------|--------|------|------|
| HTML5 / DOM 网页游戏 | `web` | Win/macOS/Linux | ✅ 生产可用 |
| Canvas / WebGL 网页游戏 | `web` + `webgl.py` | Win/macOS/Linux | ✅ 可用（视觉断言） |
| Android（真机/模拟器） | `android` (ADB) | Win/macOS/Linux | ⚠️ 代码/单测；无真机 E2E |
| Windows 桌面游戏 | `windows` (Win32) | 仅 Windows | ⚠️ 仅验证非游戏窗口截图/静止帧 |
| Linux 桌面游戏 | `linux` (X11) | 仅 Linux | ⚠️ 代码/单测；无真机 E2E |
| iOS | `ios` (WebDriverAgent) | 仅 macOS | ⚠️ 代码/单测；无真机 E2E |
| Unity（AltTester） | `unity-altester` | 任意 | 🚧 协议占位 |

Windows/Linux/Android 使用 OS 级截图与合成输入，iOS 通过 WDA 执行动作；这些路径不是进程、DLL 或内存注入，但仍需目标授权。主机平台（PS/Xbox/Switch）、云游戏串流、强反作弊线上游戏：**明确不支持**。

```bash
# 一秒钟看清本机能测哪些端、缺什么、怎么补
playranger doctor

# 原生平台冒烟观察（默认只截图，不点击；授权文件须精确匹配目标）
playranger native --platform android --package com.example.game --steps 10 --authorization-file native-auth.json
playranger native --platform windows --window-title "MyGame" --steps 10 --authorization-file native-auth.json
playranger native --platform linux   --window-title "MyGame" --steps 10 --authorization-file native-auth.json
playranger native --platform ios     --bundle-id com.company.game --steps 10 --authorization-file native-auth.json

# 允许点击客户区中心（谨慎；授权文件须含点击动作）
playranger native --platform windows --window-title "MyGame" --auto-tap --authorization-file native-auth.json
```

`native` 输出 `summary.json` / `summary.md` / `trace.jsonl` / 逐帧截图。
连续帧指纹相同只会标记为「疑似冻结」，**不会**冒充已确认缺陷。

WebGL 探测（程序内）：

```python
from playranger.core.engines.adapters.webgl import detect_web_render_mode, is_vision_required

info = detect_web_render_mode(page)      # {"mode": "webgl2", "renderer": "ANGLE (NVIDIA...)"}
if is_vision_required(info):             # Canvas/WebGL 没有 DOM 可断言
    ...                                  # 走截图 + VLM
```

## 快速使用

`test` / `replay` / `batch` / `native` / `agent` 都必须显式传入 `--authorization-file`。先按实际目标准备授权 JSON；下面以仓库 demo fixture 为例：

```json
{
  "basis": "fixture",
  "evidence": "仓库 examples/demo_game fixture，仅用于本地演示",
  "targets": ["file:///absolute/path/to/playranger/examples/demo_game/index.html"],
  "allow_actions": ["click", "wait", "set_param", "sdk_reset", "sdk_set_seed"],
  "allow_reset": true,
  "allow_page_instrumentation": true,
  "allowed_origins": []
}
```

将 `targets` 换成当前机器的精确 `file://` URL，可用 `Path("examples/demo_game/index.html").resolve().as_uri()` 生成。`basis` 说明授权依据（`owner` / `vendor` / `fixture`），`evidence` 记录依据出处；`targets` 限定目标，`allow_actions` 限定动作，`allow_reset` 与 `allow_page_instrumentation` 分别独立控制重置和页面插桩，默认均为关闭。仓库 demo/fixture 只能使用 `basis=fixture`；其他目标应使用真实的 `owner` 或 `vendor` 依据，并按最小权限删减动作与能力。该 JSON 是责任与审计声明，**不是技术证明，也不会自动核实授权真实性**。

```bash
# 测试仓库 demo（目标 URL 是位置参数）
GAME_URL=$(python -c "from pathlib import Path; print(Path('examples/demo_game/index.html').resolve().as_uri())")
playranger test "$GAME_URL" --authorization-file auth.json --goal "complete the game"

# 回放一个缺陷包目录（不是 info.json）
playranger replay output/demo/bugs/BUG-001 --authorization-file auth.json

# 批量清单必须同时提供 manifest 和授权文件
playranger batch manifest.json --authorization-file auth.json --workers 4
```

原生平台示例另需 `native-auth.json`，其 `basis` / `evidence` 应匹配真实授权依据，`targets` 精确填写对应目标标识（如 `windows:title:MyGame`），并显式授予所需动作；不能复用 fixture 声明去授权外部游戏。

## 统一 Agent（A 创作 / B 玩法 / C 测试）

三个赛题方向共用同一套结构化状态/动作契约（`GameSession` / `SessionAction` / `RuleGate`）：

```bash
# B：NPC 与玩法（角色设定 + 记忆 + 规则校验 + 状态变化后重决策）
playranger agent --mode play --policy rule --authorization-file auth.json

# C：预写 demo 测试场景（缺陷包含初始状态、种子、完整动作序列，并重放复现）
playranger agent --mode test --authorization-file auth.json

# A：创作（读工程 → 改码 → 真实跑校验 → 按失败反馈继续改）
playranger agent --mode create --max-rounds 3 --authorization-file auth.json

# 端游：Windows 原生窗口（场景分类 + OCR + UI 树；授权文件须匹配窗口目标）
playranger agent --mode play --window "游戏窗口标题" --pid 1234 --ocr --authorization-file native-auth.json

# 真实 LLM（DeepSeek deepseek-chat，密钥填在 .env）
playranger agent --mode play   --policy llm --authorization-file examples/demo_game.auth.fixture.json
playranger agent --mode create --policy llm --authorization-file examples/demo_game.auth.fixture.json
```

在 demo_game 上：C 执行预写的 4 步测试场景并断言 HP 未重置，随后由 TesterAgent 自身进行 3 次 reproduction runs（3/3）；这不是通用自主发现实验。B 被规则拦截 2 次后重新决策并通关；
A 基线失败 → 第 1 轮修 HP 仍失败 → 第 2 轮修胜利页分数 → 校验通过。
真实 LLM 实测：B 的 3 步决策全部来自 `deepseek-chat`；A 基于基线反馈用 1 轮补丁同时修复两条缺陷。
VLM 实测：百炼 Token Plan `qwen3.8-flash` 对 `output/ms_playtest/shots/c_001.png` 识别出 `scene=puzzle`、9 项 UI 元素与 6 条画面文字。

## 项目结构

```
playranger/
├── playranger/
│   ├── core/
│   │   ├── brain/         # 大脑：LLM 规划 + VLM 视觉
│   │   ├── engines/       # 引擎：试玩 + 视觉
│   │   └── agent/         # Agent：ReAct + 记录 + 回放 + 验证
│   ├── sdk/               # PlayRanger SDK
│   ├── api/               # FastAPI 后端
│   └── web/               # Web 控制台
├── examples/demo_game/    # 示例游戏（带预置 bug）
├── tests/                 # 测试
└── scripts/               # 部署脚本
```

## 接入你的游戏

### SDK 模式（推荐，测试更精准）

在自有或已获厂商书面授权的游戏工程里实现两个函数：

```javascript
window.__playranger__ = {
  get_state() { return { scene: "menu", hp: 100, interactables: [...] }; },
  do_action(action) { /* 执行动作，返回 { ok: true } */ },
};
```

### 无 SDK 模式（仅限授权目标）

对自有、已获厂商书面授权或仓库 fixture 的网页游戏，可不改游戏代码，使用 DOM + 视觉推断；该技术路径不构成对第三方游戏的自动化授权。

## 奖项定位

- 🎯 **主攻**：最佳 AI 原生游戏创作工具（DGX Spark 实体机）
- 🎯 **次攻**：最佳 Agent 工程实践（¥4,000）
- 🎯 **叠buff**：人气奖（点赞数）

## 开发路线

- **Day 1-7**：核心骨架 + 自动测试 + 一键回放 + Web 控制台
- **Day 8-14**：自动调参 + UI 爆框检测 + 健康容错 + SDK 双版本
- **Day 15-21**：P1/P2 收尾 + 真实游戏实测
- **Day 22-25**：文档 + 创作手记 + 提交材料

## 开源与下载

- **仓库**：<https://github.com/Frank2673/playranger>（公开，可下载、可提 Issue）
- **协议**：[MIT](LICENSE) —— 可商用、可修改、可再分发，保留版权声明即可
- **下载试用**（三选一）：

```bash
# 1) 直接克隆
git clone https://github.com/Frank2673/playranger.git
cd playranger && pip install -e .

# 2) 从源码包安装
pip install git+https://github.com/Frank2673/playranger.git

# 3) 下载 Release 里的 wheel
pip install playranger-*.whl
```

- **30 秒自检**：`playranger doctor` —— 不装浏览器也能跑，会告诉你缺什么
- **贡献**：Fork → 新建分支 → 提交 PR；CI 会在 Ubuntu/Windows/macOS × Python 3.10/3.12 上跑单测
- **安全边界**：修复只在 `output/fix_sandbox/` 副本中进行；原始源码只读校验

## 免责声明

本项目仅用于**自动化自有、厂商书面授权或仓库 fixture 的游戏**；禁止未授权商业游戏、平台账号、反作弊绕过、破解及未授权访问。无需登录、开源/MIT、内测或限速都不等于自动化授权。授权声明是责任与审计记录，不是技术证明。OS 合成输入不是进程/DLL/内存注入，但仍需目标授权。

## License

MIT
