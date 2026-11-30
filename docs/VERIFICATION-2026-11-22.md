# 2026-11-22 验证记录（负例与模糊输入）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test -- tests/cli-negative.test.ts tests/errors.test.ts`：**18 项全通过**（10 个 spawn 级负例 + 8 个错误码单测）。
2. `npm run check -- --archive`：

```text
# PlayRanger check（typecheck → test → build）
  1/3 PASS typecheck  3.1s
  2/3 PASS test      13.0s
  3/3 PASS build      5.1s
DONE PASS
证据：…\runs\check-20261109-215812
```

## 修复前后对照（实测）

| 场景 | 修复前 | 修复后 |
|---|---|---|
| `clean --days -1` | Node 原始堆栈 `ERR_PARSE_ARGS_INVALID_OPTION_VALUE` | `错误：INVALID_ARGUMENT_VALUE` + 下一步 |
| `doctor --nope x` | 同上（堆栈） | `错误：UNKNOWN_OPTION` + 下一步 |
| `replay --case ../../Windows/System32` | `INPUT_NOT_FOUND`（误报） | `PATH_OUTSIDE_RUNS` |
| `list --limit 3 --limit 5` | 静默取 5 | `INVALID_DUPLICATE_FLAG` |
| `check-change --contract <空文件>` | `COMMAND_FAILED` | `INVALID_JSON_INPUT`，且不外显文件内容 |

## 新增测试覆盖（摘要）

未知命令 / 未知选项 / 重复参数 / 缺 `--case` / 非法 provider·scenario·game·limit /
`--days -1`（解析层）与 `--days=-1`（业务层）/ 路径越界 / 缺文件 / 空文件 / 坏 JSON /
超 256KB 输入 / 坏配置注入 / `--help` 与 `--version` 不受影响。

## 解释限制

负例测试断言的是「退出码非 0 + 具名错误码 + 无堆栈 + 不泄露原文」，
不验证错误提示的措辞是否最优；措辞仍可能在 11-24 的文档轮再打磨。
