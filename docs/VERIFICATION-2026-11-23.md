# 2026-11-23 验证记录（冷启动 / 启动图）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test -- tests/imports.test.ts`：3 项通过
   （依赖图 ≥15 文件、无 phaser/vite/lucide、Playwright 仅动态导入）。
2. `npm run perf`：

```text
# CLI 冷启动（每种 3 次取中位数）
  PASS doctor   median=703ms p95=732ms budget=2500ms  [732, 703, 611]
  PASS list     median=863ms p95=872ms budget=2500ms  [863, 872, 778]
  INFO demo     1560ms（含探索+回放+修复，不计预算）
DONE PASS
```

3. `npm run check -- --archive`（见下方证据目录）。

## 新增测试覆盖（`tests/imports.test.ts`）

| 用例 | 断言 |
|---|---|
| 图完整性 | 访问文件数 > 15，含 `cli.ts` 与 `oracle.ts`（防空图假绿） |
| 重型依赖 | 运行期依赖集合中不含 `phaser` / `vite` / `lucide` |
| 浏览器依赖 | `@playwright/test` 不在静态 value 导入集合中，且出现在动态导入集合里 |

## 解释限制

`perf` 的预算是**结构性护栏**（3× 实测中位数），不是 SLA；同一台机器上不同负载可有 ±20% 波动。
`list --limit 1` 比 `doctor` 慢 ~160ms，因为要 stat 全部 runs 目录并读 JSON 摘要（已知、可接受）。
