# examples

可直接复制使用的最小输入文件。全部为项目自有样例，不含真实凭据。

| 文件 | 用途 | 配套命令 |
|---|---|---|
| `playrangerrc.example.json` | 本地配置模板（game/scenario/provider/budgets/runsDir） | 复制到仓库根为 `.playrangerrc.json`，再看 `npm run cli -- config` |
| `design-contract.json` | 视觉审查的设计契约（目标/必须保留/允许范围） | `npm run cli -- visual-review --case runs/<case> --contract examples/design-contract.json` |
| `visual-capture-actions.json` | 采集真实画面时按顺序执行的按键脚本 | `npm run cli -- capture-visual --url <本机地址> --actions examples/visual-capture-actions.json` |
| `patrol-self-test.json` | 巡检计划模板（显式项目/构建、操作与断言、预算） | `npm run cli -- patrol --plan examples/patrol-self-test.json --dry-run`，见 `docs/PATROL-AND-VAULT.md` |
| `asset-contract-grid-game.json` | 资产契约模板：逐对象声明「要美术还是要图元」+ 定位锚点 | `npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json`，见 `docs/ASSET-TRUTH.md` |
| `web-onboarding/signal-sort.html` | 自包含回合配色样例源码，演示游戏自己定义动作和规则 | `npm run onboarding -- starter --kit <新目录>` 生成两个构建，见 [接入指南](../docs/WEB-ONBOARDING.md) |

约定：

- 这些文件只描述**输入**，不含模型密钥；凭据一律走环境变量。
- 契约类文件（`design-contract` / `patrol-self-test` / `asset-contract-*`）由**人**写，工具只执行；改判定标准就会换哈希，旧基线随即判为不可对照。
- 修改示例后请跑 `npm run docs:check`，避免文档与文件脱节。
