# 2026-11-21 验证记录（唯一门 + runsDir 收口）

## 真正运行的命令与结果

0. `npm run typecheck`：通过。
1. `npm test`：**22 文件 / 114 项**（新增 `tests/check.test.ts` 3 项）。
2. `npm run check`：

```text
# PlayRanger check（typecheck → test → build）
  1/3 PASS typecheck  3.5s
  2/3 PASS test       4.1s
  3/3 PASS build      5.3s
DONE PASS
```

新增 `runs/check-*` 目录数 = **0**（成功不落盘）。

3. `npm run check -- --archive`：`DONE PASS` + `证据：…\runs\check-20261109-211327`；
   目录内 `build.log(415B) / meta.json(500B) / test.log(1533B) / typecheck.log(46B)`，
   `meta.steps` 三步 `exit=0`。
4. `npm run cli -- l6 --url http://127.0.0.1:8170/`（`PLAYRANGER_BROWSER_CHANNEL=msedge`）：
   `success=true`、`trap=true`、`pageErrors=0`、`httpErrors=0`，
   `directory=runs\l6-1794230044780`（确认 `runsDir` 改造未破坏适配器路径）。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 成功路径 | `ok=true`、`directory=null`、退出码 0 |
| 失败归档 | 目录含 `check-`，`boom.log` 含 stderr 文本，`meta.json` 记录 node/platform/逐步 exit |
| alwaysArchive | 成功也产出目录，`meta.ok=true` |

## 解释限制

`check` 是**工程的**门：它证明类型、单测、构建三者一致，不证明工具好用、不证明游戏正确。
`test:e2e` 未纳入（需要浏览器二进制），`l6` 属于真实构建验证，单独用 CLI 跑。
