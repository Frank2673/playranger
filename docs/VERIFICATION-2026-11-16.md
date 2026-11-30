# 2026-11-16 验证记录（人话输出 A+B）

## 真正运行的命令

0. `npm run typecheck`：通过。
1. `npm test`：**18 个测试文件、90 项通过**（新增 `tests/explain.test.ts` 4 项）。
2. `npm run demo`：退出码 0；输出先人话后 JSON：

```text
✔ 发现缺陷：chest.reward.once
  凭什么算数：1 条断言失败；固定动作回放 reproduced=true
  修复验证：PATCH_VALIDATED_PENDING_REVIEW（隔离目录里跑了同一套验收，没有改你的项目）
  证据：runs\case-a1ffeadc-f348-444c-b0a6-1d4470686ff7
  补丁：runs\repair-cb31536a-d17d-470d-b502-2cdf2c788863\patch.diff
  耗时：1602 ms
```

3. `npm run cli -- determinism`：退出码 0；人话三行 `✔ 可复现 / ✔ 证据字节一致 / ✔ 无泄漏`。
4. `npm run demo -- --json`（或 `npm run cli -- demo --json`）：只输出 JSON，无中文段落。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 确认缺陷 | 含规则名、`1 条断言失败`、`reproduced=true`、`没有改你的项目`、证据与补丁路径、耗时 |
| 未确认缺陷 | 含「不代表游戏没问题」，不含 `✔`，不含「补丁：」 |
| 确定性全过 | 三条 ✔，含摘要前 8 位与 `report.json` 路径 |
| 不可复现/泄漏 | `✖ 不可复现`、`✖ 证据字节不一致`、`✖ 疑似泄漏：2 处` |

## 说明

`demo` 的 `repair` 仍只证明「固定配方在隔离目录通过冻结验收」，不证明补丁可合并。
人话总结只做转述，不新增结论；任何一条都能在 `result.json` / `report.json` 里核对。

## 追加（11-16b）

- `npm test`：**18 文件 / 93 项**（`tests/explain.test.ts` 扩到 7 项：demo/未确认/explore/规则词典/确定性/泄漏/调参）。
- `npm run demo`：新增 `（共 16 条规则检查）` 与 `规则含义：chest.reward.once —— 同一个宝箱第二次打开不应再发奖`。
- `npm run cli -- explore --provider baseline`：同样的人话头 + 证据路径。
- `npm run cli -- tune`：`✔ 矩阵完成：32 行（grid-fixture，seed=20261112）` + `discovered` 行数 + 各配置 L1/L2/L3 触发数。
- `npm run cli -- demo --json`：输出中不含 `✔/✖/凭什么/规则含义`（脚本可安全解析）。
