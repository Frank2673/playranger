# 2026-11-20 验证记录（错误码表 / --verbose）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test`：**21 文件 / 111 项**（新增 `tests/errors.test.ts` 6 项）。
2. `npm run cli -- errors`：打印错误码表；每行 `CODE  <下一步提示>`。
3. `npm run cli -- explore --game nope`（真实报错路径）：

```text
错误：UNKNOWN_GAME
下一步：运行 `npm run cli -- doctor` 查看已注册的 games（grid-fixture / grid-maze）。
```

退出码 1。

4. 同一命令加 `--verbose`：在错误与提示之后追加堆栈（`games.ts:13` → `cli.ts` → node loader）。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 表完整性 | 每条 code 形如 `^[A-Z][A-Z0-9_]{2,}$`，提示长度 > 4 |
| 防漂移 | 源码中 `new Error("CODE")` 与模板码全部能解析到提示（missing 必须为空） |
| 安全码输出 | `错误：UNKNOWN_GAME` + `下一步：…doctor…` |
| 非安全消息 | 降级为 `COMMAND_FAILED`，输出中不含原始 `abc123` |
| `--verbose` | 不传时无堆栈；传了含 `errors.test.ts` |
| 动态码 | `MODEL_HTTP_503` → 含 `preflight`；`PREFLIGHT_HTTP_500` → 含 `预检`；未知码返回 null |

## 解释限制

提示语句是「下一步动作」，不是完整根因；报错信息本身仍不包含服务返回原文
（这是刻意的：终端历史会被截图和分享）。表内 62 条覆盖当前代码；新增错误码若忘记登记，
`tests/errors.test.ts` 的防漂移用例会失败。
