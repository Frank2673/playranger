# 2026-11-12 验证记录（离线调参 harness）

## 真正运行的命令

0. `npm run typecheck`：通过。
1. `npm test`：**15 个测试文件、78 项通过**（新增 `tests/tuning.test.ts` 5 项；11-11 为 73 项）。
2. `npm run build`：通过（gzip 358.53KB）。
3. `npm run cli -- tune`：
   - 目录 `runs/tuning-aeb6ccb8-6010-4a85-b58c-c56aa650cedd`
   - `gameId=grid-fixture`、`seed=20261112`、`rows=32`、`discovered=8`
   - 产物：`matrix.json`（逐行数据）、`report.md`（Markdown 表 + 限制）

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 确定性 | 同 seed 两次运行的 `rows` 完全相等，目录不同 |
| 行数 | `策略 4 × 恢复 4 × 场景 2 = 32` |
| L1 语义 | 协议错误在 `none` 下 `ENVIRONMENT_FAILURE` 且 L1=0；`L1` 下 L1=1 且不再环境失败 |
| L2 语义 | 撞墙策略在 `L1-L2` 下 L2=1，且仍 `discovered`/`reproduced` |
| 基线闭环 | 预置缺陷场景 `discovered=true`、`reproduced=true`、违规 > 0 |

## 矩阵里可复核的几行（同 seed 必得同样结果）

| 场景 | 策略 | 恢复 | 状态 | 动作 | L1/L2/L3 | 发现 | 违规 |
|---|---|---|---|---:|---|---|---:|
| duplicate-reward | baseline | none | DEFECT_CONFIRMED | 4 | 0/0/0 | 是 | 1 |
| duplicate-reward | noisy | none | BUDGET_TRUNCATED | 40 | 0/0/0 | 否 | 0 |
| duplicate-reward | protocol-slip | none | ENVIRONMENT_FAILURE | 0 | 0/0/0 | 否 | 0 |
| duplicate-reward | protocol-slip | L1 | BUDGET_TRUNCATED | 39 | 1/0/0 | 否 | 0 |
| duplicate-reward | wall-bump | L1-L2 | DEFECT_CONFIRMED | 8 | 0/1/0 | 是 | 1 |
| normal | wall-bump | none | GAME_TERMINATED | 16 | 0/0/0 | 否 | 0 |

## 解释限制

`discovered=8` 是「8 行出现过 `DEFECT_CONFIRMED`」，不是 8 个不同缺陷。合成策略的调用次数只是执行计数；
本轮不能、也没有声称恢复层提升了模型能力。换 seed 结论可能变化，必须一并保存新表。
