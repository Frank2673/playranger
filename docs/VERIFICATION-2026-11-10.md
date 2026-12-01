# 2026-11-10 验证记录（证据包 0.2）

日期采用 Asia/Shanghai；JSON 证据中的时间为 UTC（`2026-11-08T19:45:19Z` = 北京时间 11-09 03:45）。

## 真正运行的命令

0. `npm run typecheck`：通过（无输出即无错误）。
1. `npm test`：**13 个测试文件、70 项通过**（新增 `tests/artifact-v2.test.ts` 6 项；11-09 为 64 项）。
2. `npm run build`：通过（`dist/assets/index-*.js` 1.32MB / gzip 358.46KB）。
3. `npm run cli -- explore --provider baseline`：
   - 目录 `runs/case-7f046a66-f1ac-4898-80f9-496117d5d8b0`
   - 文件：`initial_state.json` / `rng.json` / `actions.jsonl` / `result.json` / `report.md` /
     `manifest.json` / **`build_info.json`**
   - `manifest.protocolVersion = 0.2`、`buildInfo` 在场
   - `build_info.json`：`engine=phaser`、`engineVersion=3.90.0`、`commit=null`、`input=scripted`
4. `npm run cli -- replay --case runs/case-7f046a66-...`：`same-build`、`reproduced=true`、
   `completed=true`、`divergenceIndex=null`、`violations=1`、4 步。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 0.2 往返 | manifest 升 0.2、`build_info.json` 与传入 BuildInfo 相等、`readArtifact` 返回原 episode |
| 删索引 | 删除 `files["build_info.json"]` → `INVALID_FILE_INDEX` |
| 篡改内容 | 覆写 `build_info.json` → `ARTIFACT_HASH_MISMATCH` |
| 0.1 兼容 | 无 buildInfo 的旧包仍可读，且目录里确实没有 `build_info.json` |
| commit 约束 | `"abc"` / 大写十六进制被拒；7 位十六进制与 `null` 通过 |
| 采集器 | 未提交工作树 → `commit === null`，`buildHash` 为 64 位十六进制 |

## 解释限制

`commit: null` 只说明「本工作树没有可引用的 commit」，不代表代码未经审阅。`buildHash` 覆盖
`apps/grid-game/src/game/model.ts`、`fixtures/duplicate-reward/chest.ts`、协议、会话、oracle 六个文件，
不覆盖 UI/构建脚本。manifest 本身没有签名，只有它列出的文件有哈希。
