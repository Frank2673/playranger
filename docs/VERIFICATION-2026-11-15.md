# 2026-11-15 验证记录（第一版入口）

## 真正运行的命令

0. `npm run typecheck`：通过。
1. `npm test`：**17 个测试文件、86 项通过**（新增 `tests/runs-index.test.ts` 3 项；11-14 为 83 项）。
2. `npm run cli -- --help`：打印 `PlayRanger 0.1.0` 与 16 个命令。
3. `npm run demo`：

```json
{
  "version": "0.1.0",
  "gameId": "grid-fixture",
  "case": "runs\\case-a5916ea5-a0eb-43e3-ac56-4dd1e0f3b84d",
  "status": "DEFECT_CONFIRMED",
  "actions": 4,
  "violations": 1,
  "violatedRules": ["chest.reward.once"],
  "replay": { "reproduced": true, "completed": true, "divergenceIndex": null },
  "repair": {
    "status": "PATCH_VALIDATED_PENDING_REVIEW",
    "acceptancePassed": true,
    "patchedReplayVerified": true,
    "patch": "runs\\repair-3fb7df5c-...\\patch.diff"
  },
  "elapsedMs": 1597
}
```

退出码 0。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 索引识别 | case 的 `status`/`actions`、l6 的 `L6_PASS`、determinism 的 `DETERMINISTIC`、repair 的 `acceptance=true` |
| 坏目录容错 | 非法 JSON 降级为 `status=null`；`limit=1` 只返回最新一条 |
| usage | 16 个命令都在帮助里；版本为 `x.y.z` 且与 `PlayRanger <version>` 一致 |

## 解释限制

`demo` 的 `repair` 只证明「固定配方在隔离目录里通过冻结验收」，不证明补丁可直接合并，
也不代表任意 AI 修复。`list` 是目录扫描（无索引缓存），`runs/` 很大时会变慢（11-19 处理）。
