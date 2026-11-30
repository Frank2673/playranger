# 2026-11-11 验证记录（规则接口 B 方案）

## 真正运行的命令

0. `npm run typecheck`：通过。
1. `npm test`：**14 个测试文件、73 项通过**（新增 `tests/games.test.ts` 3 项；11-10 为 70 项）。
2. `npm run build`：通过（`dist/assets/index-*.js` 1.32MB / gzip 358.53KB）。
3. `npm run cli -- doctor`：输出含 `"games": ["grid-fixture","grid-maze"]`，`adapter` 仍为 `grid-fixture`。
4. `npm run cli -- explore --provider baseline --game grid-maze`：
   - 目录 `runs/case-385cf005-d5ae-4e18-ae78-41d5b6abc9d0`
   - `status=DEFECT_CONFIRMED`、6 个动作、`modelCalls=0`
   - `build_info.json` 的 `gameId=grid-maze`
5. `npm run cli -- replay --case runs/case-385cf005-...`：`same-build`、`reproduced=true`、
   `completed=true`、`violations=1`、6 步。

## 新增测试覆盖

| 用例 | 断言 |
|---|---|
| 两实现共用契约 | 两个初始状态都通过 `GameStateSchema`；玩家与首个宝箱坐标不同；墙非空 |
| 注册表 | `Object.keys(games)` 恰为 `grid-fixture` / `grid-maze` |
| 未知游戏 | `gameRules("nope")` 抛 `UNKNOWN_GAME`（不回落默认地图） |
| 第二实现闭环 | maze 上跑 episode 得到 `DEFECT_CONFIRMED`，且 `replay(...).reproduced === true` |

## 解释限制

- 这是**同规则集、不同地图**，不证明「第二品类」可接入。
- `replay` 仍按默认规则集驱动（两实现机制相同所以结果一致）。
- `repair` 未加「非 grid 拒绝」守卫，属于已知洞，下一轮补。
