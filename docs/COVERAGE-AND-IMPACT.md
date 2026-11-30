# PlayRaanger：覆盖率账本与影响图（C9 前置）

实现日期：2026-11-10。设计来源见 `DESIGN-2026-11-10-T3-asset-truth-blast-radius.md`，工具边界见 `PROJECT-BOUNDARIES.md`。

这条道只回答两个数，两个数都必须能被抽查复算：

- **覆盖率**：这轮试玩到底摸到了游戏的多大一块？
- **影响面**：改这一行，哪些测试必须重跑、哪些契约会失效？

两者都是确定性计算：不调用模型、不改源码、不读存档；产物带 sha256，可复查。

用户原话：

> 「还有一个重要问题是一个问题需要反复改，改了一个问题新问题又出现了，把原来没问题的改错了，还一直改不好，一改全是新问题」

「改一个坏一个」通常不是修得不对，是**不知道改动的边界在哪**。影响图先把这个边界画出来，再让测试选择去对账；覆盖率则回答另一半——机器人没走过的地方，回归再绿也不代表那里没坏。

## 1. 覆盖率：分母由人写，轨迹只填分子

### 1.1 分母为什么不能由工具猜

覆盖率最常见的造假方式是工具自己决定「应该覆盖什么」：扫到多少格子就拿多少当分母，没声明的交互对象干脆不统计。这样报出来的百分比只反映扫描器的视野，不反映验收标准。

所以 `coverage` 强制要求 `--scope`，范围文件由人写，里面每一次声明都要写 `provenance`（为什么是这些、从哪读来的）。工具只做两件事：数轨迹碰了什么、把碰不到的列出来。

### 1.2 范围文件

```json
{
  "version": "0.1",
  "targetId": "grid-fixture",
  "provenance": "人工核对 apps/grid-game/src/game/model.ts：createInitialState 建 9×7 网格（x 0..8，y 0..6）…",
  "space": {
    "kind": "grid",
    "width": 9,
    "height": 7,
    "unreachable": [{"x": 4, "y": 1}, {"x": 4, "y": 2}, {"x": 4, "y": 4}, {"x": 4, "y": 5}]
  },
  "actionTypes": ["move_north", "move_south", "move_east", "move_west", "interact", "wait"],
  "interactables": ["chest-a", "chest-b"],
  "floors": {"space": 0.8, "actionTypes": 1}
}
```

- `space.kind` 两种：`grid`（宽高 + 显式不可达格，分母 = 宽×高 − 不可达）与 `named_targets`（人工列目标名）。
- `unreachable` 只写**设计上就到不了**的格子（墙、封锁区）。写错会直接暴露：轨迹走进声明不可达的格子 → `OCCUPIED_UNREACHABLE`。
- `actionTypes` 必填；`interactables` 可省略（省略即不统计这一通道），写空数组则分母为 0、百分比显示 `N/A`，不硬报 0%。
- `floors` 只把未达标标成 `below-floor`，**不改分母、不改状态语义**；没写底线就不判「不够」。

范围本身非法（越界、重复、动作表为空、整张图都不可达）→ `COVERAGE_SCOPE_INVALID`，不进入计数。

### 1.3 三条通道与状态优先级

| 通道 | 分子 | 分母 |
|---|---|---|
| 空间 | 轨迹里出现过的格子 / 目标名 | 人工范围 |
| 动作类型 | 出现过的命令 | 人工 `actionTypes` |
| 交互对象 | 出现过的 `interact` 目标 | 人工 `interactables` |

总状态按固定优先级取一个，避免「报喜不报忧」：

```
no-traces > scope-mismatch > unverified > below-floor > covered
```

- `no-traces`：一条可用轨迹都没有。**不给百分比**，只报 `空间 0/59、动作 0/6` 这样的计数——0% 会被误读成「跑过但没覆盖」。
- `scope-mismatch`：轨迹和声明打架。四类：`CELL_OUT_OF_SCOPE`（走出声明范围）、`OCCUPIED_UNREACHABLE`（走进声明不可达）、`UNDECLARED_ACTION`、`UNDECLARED_TARGET` / `UNDECLARED_INTERACTABLE`。这类是**范围写错或游戏变了**的信号，不是覆盖率低。
- `unverified`：轨迹里没有这个字段。`NO_STATE_FIELD`（repro 轨迹不存状态）、`NO_TARGET_FIELD`、`NO_ACTION_FIELD`。该通道的百分比置 `null`、渲染 `N/A`，不写 0%。
- `below-floor`：三通道都算得出来，但有人写的底线没达到。
- `covered`：唯一退出码为 0 的状态。

### 1.4 轨迹归属：跳过，而不是算错

`--inputs runs` 是常态，目录里会混着别的游戏、旧协议版本、非轨迹目录：

- 轨迹能定 `gameId` 但不是本次 `targetId` → `FOREIGN_TARGET`，**跳过**，不计入分子也不判红。
- 定不了 `gameId`（老协议 manifest 无 `buildInfo.gameId`）→ `UNKNOWN_TARGET`，跳过，宁可低估。
- 同目录 `result.json` 与 `repro.json` 并存 → 只读 `result.json`，另一个记 `DUPLICATE_VIEW`。
- 非轨迹目录静默忽略，只报数量（`ignoredDirs`）；目录里既没 `result.json` 也没 `repro.json` 时记 `NOT_A_RUN_DIR`。

所有跳过项都进报告（前 50 条明细 + 按原因计数），不再有「悄悄少读了几条」。

### 1.5 用法与产物

```powershell
npm run cli -- coverage --scope examples/coverage-scope-grid.json --inputs runs
npm run cli -- coverage --scope <范围.json> --inputs runs/case-2026... --json
```

产物在 `runs/coverage-<uuid>/`：`scope.json`（本次分母快照）、`report.json`、`report.sha256`、`report.md`。退出码：`covered` 以外一律 1。

### 1.6 本仓库实测（已复算）

命令：`coverage --scope examples/coverage-scope-grid.json --inputs runs`

```
空间 3/59（5.1%）；动作 2/6（33.3%）；交互对象 1/2（50.0%）
轨迹 21 条（case 21 / repro 0），步数 84，走到出口 0 条
状态多样性：repro 状态哈希 0 个；case 状态指纹 5 个
跳过轨迹：UNKNOWN_TARGET 7 / FOREIGN_TARGET 14
非轨迹目录 244 个
```

这就是「对抗机器人试玩最缺的那个数」：跑了 84 步、21 条轨迹，只踩到 59 格里 3 格，**一次都没走到出口**。没有这个数，回归全绿很容易被误当成「玩得挺全」。

## 2. 影响图 / TIA：先算闭包，再决定重跑什么

### 2.1 图从哪来

`impact` 用 TypeScript 编译器 API 解析仓库里的 `.ts/.tsx/.js/.jsx/.mts/.cts`（`typescript` 走动态加载，缺了就报 `IMPACT_TYPESCRIPT_MISSING`，不静默降级），只认四类静态引用：

- `import … from "x"`
- `export … from "x"`
- `import x = require("x")`
- `import("x")` / `require("x")`（字面量）

不扫 `node_modules`、`dist`、`runs`、`.git`、`.playraanger-local`、`.playranger-local`。裸 specifier 记为外部包，不展开。

### 2.2 两个闭包：运行期 vs 类型检查

| 闭包 | 边 | 用途 |
|---|---|---|
| 运行期 | 跳过 `import type` 与「全部具名导入都标 type」的语句 | 选必须**重跑**的测试文件 |
| 类型检查 | 包含类型边 | 报 `compile.modules`，说明 `tsc` 会波及多少模块 |

这不是抠细节：`import type { T }` 断了会让 `tsc` 红，但运行期行为不变，不需要重跑该测试。反过来只报「影响 45 个文件」又会让人把类型波击面当成回归范围。两个数分开给。

### 2.3 静态看不到的，必须自己说

以下一律进 `unresolved`，并置 `fullSuiteRequired: true`、`status: "unresolved"`、退出码 1：

- `import(变量)` / `require(变量)` → `DYNAMIC_IMPORT` / `REQUIRE`
- 相对路径解析不到 → `MISSING_MODULE`
- 范围里人工补充的 `dynamicEdges` **只加边，不清零**上述不确定

报告 `limits[]` 固定写明四条盲区：字符串拼模块名、配置驱动加载器、反射/事件表、契约只按自身 `sources` 定位。

### 2.4 契约要不要重跑

契约（资产契约、巡检计划）不是测试文件，但改了它的 `sources` 同样要重验：

| 情况 | 判定 |
|---|---|
| 契约文件本身被改 | **重跑**（判定标准变了） |
| 改的文件在契约 `sources` 里 | **重跑** |
| 只经依赖间接吃到改动（`sources` 的 import 闭包里有改动） | 不重跑，说明「契约扫描的文本未变」 |
| 契约没声明 `sources` | 不重跑，明说「无法按改动定位」 |

第三条是实测发现并修掉的 bug：最初拿 `sources` 的**反向**闭包（谁 import 了它）去比对，结果改成反向依赖也会误判重跑；现在用正向闭包（`sources` 自己 import 了谁）。

### 2.5 用法与产物

```powershell
npm run cli -- impact --scope examples/impact-scope-playranger.json --files packages/protocol/src/index.ts
npm run cli -- impact --scope <范围.json> --files a.ts,b.ts --json
```

`--files` 支持逗号分隔。文件必须存在，且必须落在图里或契约里，否则 `IMPACT_UNKNOWN_FILE`——静默忽略会让「我改了 A，它说没影响」变成假结论。产物在 `runs/impact-<uuid>/`（`report.json` + `report.sha256` + `report.md`）。`resolved` 之外退出码 1。

### 2.6 本仓库实测（已复算）

| 改动 | 运行期测试 | 运行期模块 | 类型检查 | 契约 |
|---|---|---|---|---|
| `packages/protocol/src/index.ts` | 31/41 测试文件（75.6%） | 38 | 45 | 0 个需重跑 |
| `apps/grid-game/src/scene.ts` | 1/41（2.4%） | 2 | 2 | 1 个需重跑（资产契约） |

图规模：65 个模块 / 304 条 import 边 / 41 个测试文件 / 14 个外部包。

改协议核心选中 75.6% 是真实结果：C9 的「选择率 ≤40%」是优化目标，**硬门是漏选 = 0**。为了把比例做好看而漏选，等于把「改一个坏一个」自动化。

### 2.7 变异探针：用真实源码验证「不漏选」

对真实仓库做三处单行变异，每次先备份、跑 `impact` 取选中集、只跑选中测试、再跑全量、最后还原并核对 sha256：

| 变异 | 选中 | 选中集失败 | 全量失败 | 漏选 |
|---|---|---|---|---|
| 宝箱奖励 `+1`（`fixtures/duplicate-reward/chest.ts`） | 14/41（34.1%） | 1 | 1 | 0 |
| 批准期限 365 → 400（`asset-ratchet.ts`） | 2/41（4.9%） | 1 | 1 | 0 |
| 网格东边界 `> 8` → `> 7`（`model.ts`） | 14/41（34.1%） | 0 | **0** | 0 |

第三条**变异存活**：TIA 没漏选（选中集确实包含唯一相关测试），但那个测试根本没走到 `x = 8`，所以全量也发现不了。这是覆盖率账本存在的直接证据——`tests/games.test.ts` 已补「四边硬边界」用例（贴边一步 `moved`、越界一步 `blocked`），重跑同一变异：

```
selected_tests_failing=1 / all_tests_failing=1 / MISSED=0
```

探针源码全部还原，sha256 与变异前一致。

## 3. 与 C9 的关系

- **覆盖率**是 C9 的前置指标：分批试玩按覆盖增量排优先级，先补「一次没走到」的区域，而不是按随机种子排。
- **影响图**给 C9 的 TIA 门提供可复算的分母：`runtime.totalTests` 是全量测试文件数，`runtime.tests` 是本次应重跑集，漏选靠变异探针验证，选择率只作优化目标。
- 两者都不改验收规则，也不调用模型；`modelCalled: false` / `sourceModified: false` 写在报告里。

## 4. 证据分级

**已验证**（本仓库命令与输出）

- `tests/coverage.test.ts` 13 项、`tests/impact.test.ts` 10 项、CLI 负向测试 2 项全通过。
- 覆盖率实测：21 条轨迹 / 84 步 → 3/59 格、2/6 动作、1/2 交互对象、0 条走通。
- 影响面实测：protocol 31/41（75.6%）、scene 1/41 + 1 个契约重跑；图 65 模块 / 304 边。
- 变异探针 3 处，还原后 sha256 一致；补测试后 m3 从存活变为被抓，`MISSED=0`。

**部分验证**

- 覆盖率的 `named_targets` 通道只有单元测试覆盖，尚未接真实非网格项目。
- 契约间接改动的判定有单测，真实仓库里还没有「只改依赖、契约文本不变」的样本。

**未验证**

- 字符串拼接 / 配置驱动的动态导入：按设计报 `UNRESOLVED` 并强制全量，但本仓库没有这类代码，无法实测。
- 非 TS 项目（纯 JS 构建脚本、Unity/Unreal 工程）不在当前扫描器范围内。
