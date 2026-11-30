# 2026-11-19 验证记录（runsDir / 索引 / clean）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test`：**20 文件 / 105 项**（新增 `tests/clean.test.ts` 7 项）。
2. `npm run cli -- clean --days 0`：dry-run，列出 **96** 条候选，`deleted=[]`（未删除任何目录）。
3. `npm run cli -- list --limit 3 --rebuild`：生成 `runs/index.json`，`entries=101`（全量）。
4. `.playrangerrc.json` 写 `{ "runsDir": "runs-dev", "budgets": { "maxActions": 10 } }`：
   - `npm run cli -- config` → `"runsDir": "runs-dev"`
   - `npm run demo` → `证据：...\runs-dev\case-...`、`补丁：...\runs-dev\repair-...\patch.diff`
   - 验证后删除临时配置与 `runs-dev/`。

## 新增测试覆盖（`tests/clean.test.ts`）

| 用例 | 断言 |
|---|---|
| runsRoot | 默认 `runs`；自定义拼在 root 下；空白串回落默认 |
| isSafeRunsDir | 接受 `runs-dev` / `out/runs`；拒绝盘符、`/tmp`、`..`、`a/../../b`、空白 |
| assertInside | 自身与 `..` 越界抛 `PATH_OUTSIDE_RUNS`；子路径放行 |
| dry-run | 只列候选、不删除、候选仍存在 |
| `--yes` | 按 `keep` 保留最新，旧目录被删且 `stat` 抛错 |
| 空目录 | 返回空结果不抛错 |
| 非法参数 | `INVALID_DAYS` / `INVALID_KEEP` |

## 解释限制

`clean` 的「大小」是递归统计的近似值（忽略统计期间被并发删除的文件）。
本轮的 `l6` / `evaluate-model` / `capture-visual` / `visual-review` 仍固定写 `<root>/runs`，
`clean` 不会自动清理它们——这是明确的未完成项，不是遗漏。
