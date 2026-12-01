# CHANGELOG

本文件记录 PlayRanger 的可观察变化。版本号遵循语义化；当前仍是 **未发布的 v0.1.0**。

约定：
- 每条都带 commit 短哈希，便于回溯；
- 只写「能指到代码或证据」的条目，不写愿景；
- 未完成项单独列在 `已知限制`，不混进「新增」。

## 0.1.0 — 2026-11-26

### 新增

- **一条命令看全貌**：`npm run demo` 串起 探索 → 证据包 → 回放 → 受限修复；`npm run check` 串起 typecheck/test/build（`64ea5fd`）。
- **CLI 入口**：`--help` / `--version` / `list` / `clean` / `config` / `errors`；`--json` 供脚本（`64ea5fd`、`7b550ee`、`0c3b965`、`4975fd7`）。
- **人话输出**：`demo` / `determinism` / `list` / `explore` / `campaign` / `tune` 先给自然语言摘要，再给 JSON；含「凭什么算数」「规则含义」（`8ea96e2`、`8c8f971`）。
- **安装分发**：`bin/playranger.mjs`、`playranger` + `playranger-cli` 双命令、`resolveRoot()`（`PLAYRANGER_HOME`）、`files` 白名单、`tsx` 作为运行时依赖（`f6f3c0a`）。
- **本地配置**：`.playrangerrc.json`（game / scenario / provider / budgets / runsDir），严格校验，`config` 命令显示每个值的来源（`0c3b965`）。
- **产物治理**：`runsRoot()` 统一产物目录、`runs/index.json` 全量索引、`clean`（默认 dry-run、保留最新 N 个）（`7b550ee`）。
- **错误 UX**：62 条错误码 + 每条一句「下一步」、`errors` 命令、`--verbose` 堆栈（`4975fd7`）。
- **验证门**：`check` 失败自动归档 `runs/check-<stamp>/`（日志 + meta.json）、`--archive` 成功也留证（`7b913e7`）。
- **性能门**：`perf` 量 doctor/list 冷启动（3 次中位数，预算 2.5s）；`tests/imports.test.ts` 守卫启动图不得含 Phaser/Vite/Lucide（`9870f55`）。
- **文档工程**：`docs/TROUBLESHOOTING.md`（13 个症状）、`examples/README.md`、`docs:check`（静态校验 + 6 条只读实跑）（`850bd1a`）。
- **冻结记录**：`npm run freeze` 一次跑完三道门并落「每个数字带出处」的 manifest/report（本次提交）。

### 修复

- **参数错误崩栈**：`parseArgs` 抛错在主 try 之外，`--days -1` / 未知选项会直接打 Node 堆栈 → 改为具名码 `INVALID_ARGUMENT_VALUE` / `UNKNOWN_OPTION`（`63ccd86`）。
- **越界误报**：`withinRoot` 先 realpath 后判越界，导致不存在的越界路径报 `INPUT_NOT_FOUND` → 改为词法检查前置（`63ccd86`）。
- **重复参数静默覆盖**：`--limit 3 --limit 5` 取最后一个 → `INVALID_DUPLICATE_FLAG`（`63ccd86`）。
- **全局安装启动即崩**：`@playwright/test` 被静态导入 → 改惰性加载，缺包只报 `PLAYWRIGHT_NOT_INSTALLED`（`f6f3c0a`）。
- **`list` 时间显示成 UTC**：看起来像时钟错乱 → 改本地时区格式化（`64ea5fd`）。
- **仓储门误判**：`VerifyWxSdkStagedOut` 类比问题不存在于此仓，但同类「按文件名判残留」的思路本轮以「按内容/结构判定」规避（见 `docs/journal/2026-11-19.md` 的索引与 clean 设计）。

### 变更

- **规则判定**：`verifyTransition` 从「只查宝箱奖励」扩为 8 组跨适配器不变量（拒绝不改状态 / tick+1 / 金币不减 / 位移与事件一致 / 钥匙与出口口径 / 宝箱标记）（`43eedd1`）。
- **证据包 0.2**：manifest 判别联合 0.1/0.2、`build_info.json`、`BuildInfo.commit` 可空（工作树未提交时不伪造）（`43eedd1`）。
- **规则接口**：`GameRules` + `grid-maze` 第二实现 + `--game`，runner 不再绑定单一地图（`43eedd1`；C 方案仍未做）。
- **报告**：四节（结论/证据/限制/未知）+ `episodeDigest` + 四类泄漏扫描 + `determinism` 命令（`3a7dc96`）。
- **调参 harness**：确定性合成策略（noisy / protocol-slip / wall-bump）× 恢复配置 × 场景矩阵（`126fa14`）。
- **L6 诊断**：浏览器控制台 / pageerror / requestfailed / 4xx-5xx 常驻采集并写进 artifact（`5a17bdf`）。
- **控制台编码**：Windows 交互终端启动时自动 `chcp 65001`，可用 `PLAYRANGER_NO_UTF8=1` 关闭（`8014c39`）。

### 测试

- 单元/集成：**54 → 132 项（25 个文件）**。
- 新增守卫：错误码防漂移（源码扫描）、启动图（禁止重型依赖）、文档命令一致性、CLI 负例 10 项（真实 spawn）、check 归档 3 项、clean 7 项、配置 5 项、确定性 5 项、调参 5 项。

### 安全与隐私

- 非安全错误消息（可能夹带服务返回/凭据）一律不打印原文，降级为 `COMMAND_FAILED`。
- 证据包扫描四类泄漏：本机 root 路径、盘符路径、`Bearer <token>`、`api_key=`（`3a7dc96`）。
- 模型密钥只走环境变量，不写入配置文件与仓库。

## 已知限制

- DGX Spark 真机未验证；`preflight` 只核对服务自报接口。
- 真实 VLM 未配置：`visual-review` 在无凭据时只产出 blocked 记录，不含视觉结论。
- 真实模型增益未验证：L1/L2/L3 对照只来自合成策略，不是模型效果。
- 第二品类游戏未支持：状态契约仍是宝箱/钥匙/出口，C 方案（world 判别联合）未做。
- `test:e2e` 未纳入默认 `check`（需要浏览器二进制）；`l6` 属于运行期验证，单独跑。
- 确定性只承诺同构建、同 Node 版本、同策略。
