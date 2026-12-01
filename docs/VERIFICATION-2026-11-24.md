# 2026-11-24 验证记录（文档与示例）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm run docs:check`：`# 文档命令校验（4 份）` → `DONE PASS`（0 处不一致）。
2. `npm run docs:check -- --exec`：

```text
# 只读命令实跑
  PASS doctor exit=0
  PASS config exit=0
  PASS errors exit=0
  PASS list --limit 1 exit=0
  PASS --version exit=0
  PASS --help exit=0
```

3. `npm test -- tests/docs.test.ts`：3 项通过。
4. `npm run check -- --archive`：

```text
  1/3 PASS typecheck  5.1s
  2/3 PASS test      17.9s
  3/3 PASS build      8.8s
DONE PASS
证据：…\runs\check-20261109-225244
Test Files  25 passed (25)
Tests      132 passed (132)
```

## 新增测试覆盖（`tests/docs.test.ts`）

| 用例 | 断言 |
|---|---|
| 文档命令存在 | `checkDocs()` 返回空（未知 script / 未知命令都会失败并打印明细） |
| 单一事实源 | `knownCommands` 每一项都出现在帮助文本 |
| 规模守卫 | 命令数 ≥ 20，帮助文本含 `PlayRanger` |

## 解释限制

校验覆盖「命令/脚本是否存在」，不覆盖参数语义与输出正确性；
`--exec` 只跑只读命令，有副作用的命令（全局安装、`clean --yes`）不会被自动执行。
