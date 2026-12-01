# 2026-11-18 验证记录（本地配置）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test`：**19 文件 / 98 项**（新增 `tests/config.test.ts` 5 项）。
2. 无配置文件：`npm run cli -- config` →

```json
{ "path": null, "found": false, "config": {},
  "effective": { "provider": "baseline", "gameId": "grid-fixture", "scenario": "duplicate-reward", "budgets": {} },
  "sources": { "provider": "default", "game": "default", "scenario": "default", "budgets": "default" } }
```

3. 写入 `.playrangerrc.json`（`grid-maze`、`maxActions=12`、`maxMs=30000`）后：`found=true`、
   `sources.game=config`、`sources.budgets=config`；`npm run demo` 输出 `"gameId": "grid-maze"`、
   `"actions": 6`（12 的预算内完成）。
4. `npm run cli -- demo --game grid-fixture`：`"gameId": "grid-fixture"`（CLI 覆盖配置）。
5. 删除临时配置后 `config` 回到 `found=false`；仓库保留 `examples/playrangerrc.example.json`。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 无文件 | `path=null`、`config={}`，默认路径以 `.playrangerrc.json` 结尾 |
| 合法配置 | game/scenario/provider/budgets 全部读出 |
| 坏 JSON | `INVALID_CONFIG_JSON` |
| 未知字段 / 越界预算 / 非法 scenario | 三种都 `INVALID_CONFIG` |
| `PLAYRANGER_CONFIG` | 指向自定义路径时优先读取该文件 |

## 解释限制

配置只提供默认值，不改变命令语义；模型 URL / 密钥仍只走环境变量。
`runsDir` 尚未接线（11-19 与 runs 索引一起做），当前产物固定在 `<root>/runs`。
