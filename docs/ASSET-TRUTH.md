# PlayRaanger：资产真值与精确指向（C8）

实现日期：2026-11-10。设计来源见 `DESIGN-2026-11-10-T3-asset-truth-blast-radius.md`，工具边界见 `PROJECT-BOUNDARIES.md`。

## 1. 这条道解决什么

用户原话：

> 「真实的游戏环境场景生成后接入真实游戏环境全部都变成了方块，角色是方块设计，地图和别的一切都是一个巨大的方块组件生态……我做游戏设计开发却不能指哪打哪，我不想做就不要硬改硬加」

「变成方块」不是一个原因，是五个。C8 把五个拆开分别判：

| # | 根因 | 典型形态 | 本版本覆盖 |
|---|---|---|---|
| 1 | 代码直接画图元，压根没打算用美术 | `gfx.fillRect()` / `add.rectangle()` 代替 `add.image()` | ✅ |
| 2 | Unity `.meta` / GUID 断链 | 贴图引用丢 GUID，回退成粉色/方块 | ❌ 未实现，不假装覆盖 |
| 3 | Unreal Redirector / 未 cook 的 `TSoftObjectPtr` | 编辑器正常、打包后方块 | ⚠️ 只覆盖 Web 形态（源目录 ↔ 构建产物差分） |
| 4 | Godot `.import` / `uid://`、Phaser 纹理 key 不匹配 | key 拼错 → 静默回退 | ✅（Phaser/Pixi/DOM/generic 四道） |
| 5 | 字体子集缺字形 | 中文变豆腐块 | ⚠️ 契约可声明 `font-glyph-set`，字形级检查未实现 |

根因 #1 是市面上没人负责查的那一种——引擎不报错、CI 不失败、截图里它就是「一个方块」。这也是本道的主要产出。

## 2. 怎么用

```powershell
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json
npm run cli -- asset-truth --contract <契约.json> --baseline runs/asset-truth-<id> --json
```

不开浏览器、不调用模型、不读写游戏存档。产物落在 `runs/asset-truth-<uuid>/`：`report.md`（给人看）、`ledger.json`（给机器 diff）、`ledger.sha256`（防篡改）、`contract.json`（本次判定标准的快照）。

退出码：`status` 不是 `wired` 就置 1。**`unverified` 也置 1** —— 查不了不等于通过，否则 CI 会把「没验」当「没问题」。

### 契约由人写，工具只执行

这是「我不想做就不要硬改硬加」的技术落点：如果契约里写「本项目就是方块生态」，门就是绿的。工具永远不裁决美术风格，只裁决**声明与实际接线是否一致**。

```json
{
  "version": "0.1",
  "targetId": "grid-fixture",
  "targetKind": "tool-self-test",
  "engine": "phaser",
  "sources": ["apps/grid-game/src/scene.ts"],
  "publicDir": "public",
  "buildOutputDir": "dist",
  "anchorWindowLines": 12,
  "objects": [
    {"objectId": "chest", "requires": "asset", "kind": "sprite",
     "anchors": ["of state.chests"], "assetPath": "public/assets/chest.svg"},
    {"objectId": "tile", "requires": "primitive-by-design", "anchors": ["(x + y) % 2"],
     "note": "棋盘格底纹是设计意图，不是缺美术。"}
  ],
  "grounding": {"nameLevelIds": ["chest"], "screenLevel": false, "engineLevel": false}
}
```

- `requires`：`asset`（必须有真美术，检出图元即 FAIL）/ `primitive-by-design`（就是要图元，不判红）/ `text-only` / `optional`。
- `anchors`：源码里定位绘制区的**字面文本**，由人声明。没命中就报 `ANCHOR_NOT_FOUND`，绝不静默通过、绝不模糊匹配。
- `anchorWindowLines`：锚点往后取多少行找第一次绘制调用（3–60，默认 12）。窗口里同时出现资产引用与图元绘制会额外记 `ANCHOR_WINDOW_AMBIGUOUS`(medium)，提示锚点可能圈到了隔壁对象。
- `assetPath` / `sha256`：钉死应该接到哪个文件、内容是什么。给了 `sha256` 必须给 `assetPath`；给了 `buildOutputDir` 必须给 `publicDir`。
- `sources`：显式列出，最多 40 个，单文件 ≤2MB。不递归扫全项目，不读 `.env`、凭据或二进制资产内容（只算哈希与字节数）。

契约哈希（`contractSha256`）参与基线可对照判定：契约变了就是判定标准变了，两次不是同一个验收，直接判 `ASSET_BASELINE_INCOMPATIBLE`。

## 3. 判据

### 三值诚实

| 档 | 含义 | 退出码 |
|---|---|---|
| FAIL | 有证据的契约违反 | 1 |
| UNVERIFIED | 查不了，但**没有证据说它坏** | 1 |
| PASS | 核实通过 | 0 |

`UNVERIFIED` 只在工具确实缺信息时出现，并且会说明缺什么：纹理 key 不是字面量（`TEXTURE_KEY_NOT_LITERAL`）、注册路径不是字面量（`ASSET_PATH_NOT_LITERAL`）、契约没给 `publicDir`（`PUBLIC_DIR_UNSET`）。这三种情况**不得**写成 `MISSING_ASSET_FILE` —— 把「查不了」写成「坏了」和把「坏了」写成「没问题」是同一类谎报。

补上缺的信息，同一个对象立刻从 `EXISTENCE_UNVERIFIED` 变成 `WIRED`；这一条被 `tests/asset-truth.test.ts` 钉住。

### 契约违反一律 FAIL，不降级为 WARN

8 类，全部由真实代码路径打出（`CONTRACT_VIOLATIONS`）：

`PRIMITIVE_INSTEAD_OF_ART`、`UNRESOLVED_TEXTURE_KEY`、`MISSING_ASSET_FILE`、`MISSING_FROM_BUILD`、`ASSET_HASH_MISMATCH`、`ASSET_PATH_MISMATCH`、`ANCHOR_NOT_FOUND`、`RENDER_CALL_NOT_FOUND`。

另有全局事实 `DUPLICATE_TEXTURE_KEY`(high)：同一个纹理 key 被注册多次且路径不同。Phaser 里后者静默覆盖前者，接到哪张图取决于注册顺序——被覆盖的那条**解析结果本身可能完全健康**，所以只在对象行上看是查不出来的。台账按实际生效的那一条解析，不假装是第一条。

每条异常都带 `rootCauseConfirmed: false`：工具给根因假设，不宣称自己确认了根因。

### 精确指向（Grounding）三档

| 档 | 含义 | 本版本 |
|---|---|---|
| T1 名字 | `observe()` 为该 objectId 返回稳定 id | 按契约声明核实，给覆盖率 |
| T2 屏幕 | 截图坐标 → 对象 | `available: false`（需要引擎侧射线/canvas 命中钩子） |
| T3 引擎 | 引擎远端 API（Unity MCP / Unreal Remote Control / Godot remote） | `available: false`（未接入） |

**判据：精确指向 ≥95% 只在有 T3 的项目上要求。** 没有 T3 就没有真正的「指哪打哪」，此时显式输出 `GROUNDING_UNAVAILABLE`、`halted: true`，接地道停止——工具不会从截图像素猜对象。契约声明了工具侧并不具备的接地能力，报 `GROUNDING_DECLARED_UNVERIFIABLE`(high)：不能被核实的声明不允许静默通过。

### 台账跨构建可 diff

`ledger.json` 只含确定性事实，`assetLedgerDigest` 剔除时间戳与耗时。同一契约下：已接线退化成占位记 `ASSET_DEGRADED`(high)，可直接当回归阻断；修好了记 `improved`，历史不抹掉。跨 `targetId` 或跨契约哈希一律判不可对照。

台账被手改过（例如把 FAIL 改成 PASS）→ `readAssetLedger` 抛 `ASSET_LEDGER_HASH_MISMATCH`，不能拿它当基线。

## 4. §4.7 验收实测

判据：注入 10 起已知方块事故 → 拦下 ≥9、误报 ≤1；契约违反必须 FAIL 不得 WARN；接地 ≥95% 只在有 T3 的项目上要求，无接地则输出 `GROUNDING_UNAVAILABLE` 并停止；单次体检 ≤60s。

`tests/asset-truth.test.ts`（39 个测试，实测 490ms）在临时目录里搭一个 phaser 夹具项目，段间固定 4 行空档配 `anchorWindowLines: 3`，保证每个锚点窗口只圈住自己那一段：

| # | 注入事故 | 拦下的判定码 |
|---|---|---|
| 1 | `gfx.fillRect()` 代替精灵 | `PRIMITIVE_INSTEAD_OF_ART` |
| 2 | `add.rectangle()` 工厂图元 | `PRIMITIVE_INSTEAD_OF_ART` |
| 3 | 引用从未注册的纹理 key | `UNRESOLVED_TEXTURE_KEY` |
| 4 | 注册路径 404 | `MISSING_ASSET_FILE` |
| 5 | `public/` 里有、`dist/` 里没有 | `MISSING_FROM_BUILD` |
| 6 | 资产被换成占位图（哈希不符） | `ASSET_HASH_MISMATCH` |
| 7 | 解析到的不是契约钉死的那个文件 | `ASSET_PATH_MISMATCH` |
| 8 | 重构后锚点一次都没命中 | `ANCHOR_NOT_FOUND` |
| 9 | 锚点命中但窗口内没有绘制调用 | `RENDER_CALL_NOT_FOUND` |
| 10 | 同 key 二次注册，后者静默覆盖 | `DUPLICATE_TEXTURE_KEY` |

4 条对照组（误报实测 0）：`hero` → `WIRED`（含 sha256 与构建产物核对）、`tile`（`primitive-by-design`）→ `PRIMITIVE_BY_DESIGN`、`label`（`text-only`）→ `TEXT_ONLY_OK`、`deco`（`optional` + 图元）→ `OPTIONAL_ABSENT`。

结果：拦下 **10/10**（判据 ≥9），误报 **0**（判据 ≤1），`summary.contractViolations = 9`（事故 10 是全局事实，不归属单个对象），8 类契约违反判据全部被真实打到，单次体检 490ms ≪ 60s 预算。

### 对仓库自家代码的首次实测

```powershell
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json
```

```
grid-fixture：6 个对象，契约违反 3（FAIL），接线正常 2，判定不了 0，已声明图元 1；
异常 5 条（high 3）；接地不可用（GROUNDING_UNAVAILABLE）；耗时 9ms。
  [PASS] player → WIRED @ apps/grid-game/src/scene.ts:18 add.image()
  [PASS] chest  → WIRED @ apps/grid-game/src/scene.ts:63 add.image()
  [FAIL] exit   → PRIMITIVE_INSTEAD_OF_ART @ apps/grid-game/src/scene.ts:50 fillRoundedRect()
  [FAIL] key    → PRIMITIVE_INSTEAD_OF_ART @ apps/grid-game/src/scene.ts:57 strokeCircle()
  [FAIL] wall   → PRIMITIVE_INSTEAD_OF_ART @ apps/grid-game/src/scene.ts:41 fillRoundedRect()
  [PASS] tile   → PRIMITIVE_BY_DESIGN @ apps/grid-game/src/scene.ts:35 fillRoundedRect()
接地：T1 名字 1/6；T2/T3 不可用 → GROUNDING_UNAVAILABLE，接地道已停止，不从像素猜对象。
```

这不是编出来的事故：`apps/grid-game/src/scene.ts` 里的出口、钥匙、墙**确实**是代码画的图元，而角色和宝箱确实接到了 SVG。`player` 一行的完整链路被核实到 `key "ranger" → public/assets/ranger.svg → 字节数 + sha256 → dist/ 里有`。T1 只有 1/6，因为 `packages/protocol` 里只有 `Chest` 带 `id`，`player`/`keyPosition`/`exitPosition`/`walls` 都是裸坐标——名字接地的上限由协议决定，不由工具决定。

这 6 个结论被 `tests/asset-truth.test.ts` 钉住：谁把 `scene.ts` 改漂了，测试会先响。

## 5. 边界

- 只扫契约里显式列出的 `sources`；不递归扫全项目，不读 `.env`、凭据或二进制资产内容。
- 全部判定是静态确定性检查，模型调用 0；「这里是方块」是代码事实，不是审美意见。工具不裁决美术风格。
- 引擎道当前实现 phaser / pixi / dom / generic。Unity `.meta`-GUID、Unreal Redirector/cook、Godot `.import`-`uid://` **尚未实现，不假装覆盖**。
- 不修改游戏源码与素材；修法只写进报告，由人决定改不改。
- 静态解析不到就报「解析不到」，不猜运行时值；哈希不是访问控制。
- 台账同时是 X3 视觉互证的证据来源：`visual-review --asset-ledger <runs/asset-truth-id>` 用它判定视觉结论能不能立项。
  台账哈希不符时在调模型之前就退出（`ASSET_LEDGER_HASH_MISMATCH`），不拿被改过的证据给视觉结论背书。见 `SGLANG-AND-VISUAL.md` §4.1。

## 6. 债务棘轮：允许带债进场，不允许悄悄加债

中期项目第一次跑出 3 条 FAIL 时，团队只有两条路：关掉这道门，或者停下来全修。两条都不可持续。
棘轮给第三条：**承认这笔债、签字、到期重审**，但账面只许变小。

这个形态来自三处成熟做法，但都去掉了它们的放宽口子：

| 先例 | 它怎么做 | 我们改了什么 |
|---|---|---|
| Applitools 基线批准 | 人审 diff 后点批准，基线绑定到那一张图 | 保留「人批准」，去掉「批了就永久有效」：单条最长 365 天 |
| Roslyn `[SuppressMessage]` / unity-meta-check 忽略文件 | 按规则 id 抑制，可永久、可无条件 | 不能覆盖「查不了」、不能预先批准、判定形态一变即失效 |
| Asset Store 提审校验 | 错误/警告分级，上传时硬门 | 保留硬门，加上「契约一改旧批准全废」 |

### 命令

```powershell
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json --approvals-draft
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json --approvals <由人补完的批准文件>
```

`--approvals-draft` 只写 `approvals.draft.json`（`status: "draft"`，`reason`/`owner`/`expiresOn` 留空）。
**草稿喂回去会被 `APPROVALS_DRAFT_NOT_ACCEPTED` 直接拒绝** —— 工具不给自己发批准。

### 判定

| 状态 | 含义 | 阻断 |
|---|---|---|
| `APPROVED` | 在有效期内，且判定形态没变 | 否 |
| `NEW` | 契约违反，没有批准覆盖 | **是** |
| `CHANGED` | 有批准，但判定形态变了（如 `PRIMITIVE_INSTEAD_OF_ART` → `MISSING_ASSET_FILE`） | **是** |
| `EXPIRED` | 批准到期，欠债还在 | **是** |
| `BURNED_DOWN` | 批准过的问题这次没了，应删条目 | 否 |
| `UNVERIFIED` | 查不了。**永远不能进批准文件** | 否（但整体仍置红） |

加载期就拒绝的六类：未知 `objectId`（不能预先批准）、批准 `EXISTENCE_UNVERIFIED`、批准通过态、
有效期超 365 天或到期日不晚于批准日、占位理由（去标点后不足 6 个不同字符）、同一对象重复批准。
另外 `targetId` 或 `contractSha256` 不符一律拒绝 —— 契约变了就是人的意图变了，旧批准不能顺延。

### 对仓库自家台账的实测

```powershell
npm run cli -- asset-truth --contract examples/asset-contract-grid-game.json --approvals-draft --json
# → runs/asset-truth-c6e04485-*/approvals.draft.json，3 条：exit / key / wall，全部 PRIMITIVE_INSTEAD_OF_ART
# → exit、key、wall 分别是 scene.ts:50 fillRoundedRect / :57 strokeCircle / :41 fillRoundedRect
```

三条全批 → `棘轮：守住 —— 已批准 3，已还清 0，无未核实项`，**退出码 0**；
只批两条（故意漏 `wall`）→ `棘轮：被突破 —— 新增 1`，**退出码 1**。
两次都是 8–9ms、模型调用 0、未改源码。

注意 `status` 仍是 `issues-found`：台账不撒谎，3 条违反还在；**是棘轮而不是台账**决定 CI 过不过。
有批准文件时退出码 = `棘轮阻断 || 未核实 > 0`；没有批准文件时退回原来的 `status !== "wired"`。

### 边界

- 承认欠债是设计决定；承认「不知道」不是。所以 `EXISTENCE_UNVERIFIED` 不可批准。
- 批准不写进 `runs/`（那是产物目录）；由人放进仓库，走 code review 留痕。
- 棘轮只压缩「已知欠债的账」，不改变判定本身：判定码与 `CONTRACT_VIOLATIONS` 一条没动。
- 已还清的条目必须删掉，否则批准文件会退化成永久白名单。
- 这套机制**不做美术裁决**：它只记录「谁在什么时候承认了哪笔债」。要不要修，仍由人定。
