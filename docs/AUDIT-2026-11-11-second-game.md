# 审计：第二游戏接入的真实阻碍（排期 11-11）

> 结论先行：**当前协议表达不了第二个「不同规则」的游戏**，只换地图不构成第二游戏。
> 直接开 `apps/puzzle-game` 会产出「看着像接入、其实仍是网格游戏换皮」的证据，属于过度声明。
> 本文件记录证据、代价与推荐顺序；排期顺延，不假装完成。

## 证据（来自代码，不是推测）

`packages/protocol/src/index.ts` 的 `GameStateSchema` 把「宝箱 / 钥匙 / 出口」写进了协议：

```text
chests: Chest[] (length 2)
hasKey / keyPosition / exitPosition
scenario: "normal" | "duplicate-reward" | "blocked-route"
```

`packages/runner/src/oracle.ts` 的规则也直接读这些字段（`chest.reward.*`、`key.*`、`exit.*`）。
`packages/runner/src/repair.ts` 的受限配方同样是宝箱奖励函数。

因此：

- 换地图 / 换坐标 / 换奖励 = **参数化**，不是第二游戏。
- 真正的第二游戏（例如消除、卡牌、横版动作）没有 `chests/hasKey/exitPosition` 语义，
  现有 oracle、修复配方、`ruleVersion: "chest-v1"` 全部失效。

## 三个可选方案与代价

| 方案 | 做法 | 代价 | 风险 |
|---|---|---|---|
| A 参数化 | 新增地图包，`gameId` 区分 | 0.5 天 | 只能叫「关卡包」，不能叫第二游戏 |
| B 规则接口 | 抽出 `GameRules`（create/legal/apply/stateId），runner 只依赖接口 | 0.5–1 天 | 状态仍是同一 `GameState`，第二游戏仍受限 |
| C 状态契约泛化 | `state` 变判别联合（`GridWorld | MatchWorld | …`），每游戏自带 oracle 包与修复配方 | 3–4 天 | 触及协议、artifact 校验、replay、repair、报告全部层 |

推荐顺序：**B（今天可做）→ C（需要单独 3 天窗口）**；A 只作为「关卡包」记录，不写成第二游戏。

## B 的验收（若排入 11-12）

- `apps/grid-game/src/game/rules.ts` 导出 `GameRules` 接口；`episode`/`replay`/`cli` 不再直接 import `createInitialState`。
- 第二个实现 `rules-maze.ts`（同状态契约、不同地图与墙密度）通过同一套测试。
- `manifest.ruleVersion` 由常量改为 `GameRules.ruleVersion`（仍受 schema 约束）。
- 不改变 0.1/0.2 证据包可读性。

## C 的验收（若排入 11-13 之后）

- `GameStateSchema` 拆为 `world` 联合；每个 world 自带 `oracle` 包与 `repair` 配方。
- 旧 0.1/0.2 证据包（grid）仍可读；跨 world 回放明确拒绝而不是静默降级。
- 第二游戏必须有**独立缺陷**与**独立正常构建对照**，不允许复用宝箱语义。

## 本轮结论

11-11 按「记录阻碍 + 给出 B/C 方案」收口，不产出第二游戏代码。
这是排期顺延，不是完成；README 的「第二游戏接入：未完成」保持原样。
