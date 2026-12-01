# 2026-11-14 验证记录（证据脱敏与确定性）

## 真正运行的命令

0. `npm run typecheck`：通过。
1. `npm test`：**16 个测试文件、83 项通过**（新增 `tests/determinism.test.ts` 5 项；11-12 为 78 项）。
2. `npm run build`：通过。
3. `npm run cli -- determinism`：
   - 目录 `runs/determinism-eaafdf45-3000-451a-82ed-842122101d22`
   - `deterministic=true`、`artifactIdentical=true`
   - episode 摘要（两次相同）`33ae36c4e20618b4646a88be7d3eb0239c35b6baffc26e6b12969aa6e881cb7f`
   - 证据目录摘要（两次相同）`53f033e864d93154afb6551c1fdcc30ce796fb14be068f8c27d504b2da205609`
   - `leaks=[]`，退出码 0

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 两次运行 | `deterministic` 与 `artifactIdentical` 均为 true，`leaks` 为空，摘要为 64 位十六进制 |
| 摘要敏感性 | 篡改一步的 `after.coins` 后摘要改变 |
| 泄漏扫描 | 植入 root 路径 / `C:\...` / `Bearer ...` 三类内容时命中三种模式 |
| 干净目录 | 只有普通 Markdown 时零命中 |
| 报告分节 | 含「结论/证据/限制/未知（未验证）」四节，且不含 `process.cwd()` |

## 解释限制

确定性证据只覆盖「同一构建 + 同一 Node 版本 + 同一策略」。两次产物字节一致是因为证据包用 0.1 manifest；
0.2 带 `createdAt`，字节必然不同（内容摘要仍相同）。泄漏扫描是模式匹配，不构成完整敏感信息审计。
