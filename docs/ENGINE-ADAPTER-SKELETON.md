# 适配层机制验证骨架，非游戏品类、非真实引擎接入

> 适配层机制验证骨架，非游戏品类、非真实引擎接入。本文件只描述接入契约、注册表与接地判定的骨架，不实现任何具体引擎，也不宣称第二游戏接入。

## 范围（做什么 / 不做什么）

**做**：定义最小接入面（`GameAdapter` 的 observe/act 加 `checkpoint/restore`）、`EngineAdapter` 契约骨架、适配器注册表，以及接地三级（T1/T2/T3）的可用性判定；能力声明如实暴露注册表状态。

**不做**：不实现 Unity / Unreal / Godot 或任何具体引擎适配器；不预置任何假引擎实现；不改 `GameStateSchema`（`world` 判别联合是 C 方案，不在本骨架范围）；不改 `oracle.ts` / `repair.ts` / `artifact.ts` 等判定层；不改 `dashboard.ts` / `KINDS` / `funnelCard`；不碰 `linkage.ts` / `session-persistence.ts`；不宣称任何引擎「已接入」。

## 接入契约（骨架）

- `EngineAdapterDescriptor`（zod，`.strict()`）：`id`、`engine`、`platform`、`grounding{nameLevel,screenLevel,engineLevel}`、`truthSource`（**必填**）、`status: "skeleton" | "available"`。内置条目默认 `skeleton`。
- `EngineAdapter` 接口：`observe()` / `act()` 可同步或 Promise（夹具同步、真实桥多为异步）；`checkpoint(): Snapshot` 与 `restore(snapshot): void` 是确定性闭合的最小面；`readonly descriptor` 供能力声明读取。
- 注册表：`registerEngineAdapter` / `getEngineAdapter` / `listEngineAdapters`，默认空、重复 id 拒绝、descriptor 重新过 schema。**注册一个 descriptor 不代表引擎已接入。**
- `groundingAvailability(descriptor)` 返回 `{ granted, blocked }`，是 preflight / 资产真值层可复用的单一判定事实源。

## 接地三级与诚实语义

- T1 `nameLevel`：`observe()` 会为哪些 `objectId` 返回稳定 id。
- T2 `screenLevel`：截图坐标 → 对象，需要引擎侧射线 / 命中钩子适配器。
- T3 `engineLevel`：引擎远端 API（Unity MCP / Unreal Remote Control / Godot remote）。

判定纪律：`status="skeleton"` 的适配器**一律不授予任何 level**——即便它声明了真值口径来源。只有 `status="available"` 且 `truthSource` 非空，声明为 true 的 level 才被授予；无真值口径则已声明 level 列为 blocked。能力表 `engineAdapters` 原样上报 `skeleton`，不计入 `available`；`secondGameCategory` 固定为 `not-implemented`。

## 必须由用户提供的前置条件（缺一不可）

1. **已授权的真实游戏项目**：非夹具、非本仓样例，且明确允许脚本化控制与检查点；夹具流程不得卖成「任意游戏通用能力」。
2. **稳定对象 ID**：`observe()` 能返回稳定 `targetId`，`objectId` 形如 `^[\\w.:-]{1,80}$`；契约以 `nameLevelIds` 声明。
3. **可复现 build**：稳定 `buildHash` / `commit`、`engine` / `engineVersion`、目标平台与分辨率，落盘 `build_info.json`。
4. **可脚本化状态桥**：在目标平台可注入并暴露 `observe/act/checkpoint/restore`（或提供 Unity MCP / Unreal Remote Control / Godot remote 等 T3 通道）。
5. **确定性检查点 / 重置**：可把游戏 set/reset 到确定初始状态，对齐 `SnapshotSchema`，否则 replay / oracle / repair 无法闭合。
6. **该引擎的资产真值口径**：Unity `.meta`-GUID、Unreal Redirector/cook、Godot `.import`-`uid://` 等引用判据来源。
7. **独立缺陷 + 独立正常构建对照**：该游戏至少一份独立缺陷样本与一份独立正常构建，用于 oracle 不变量与修复配方验证，不复用宝箱语义。

## 边界纪律

- **换地图 / 换坐标 / 换奖励不算第二品类**，只算参数化「关卡包」；能力表「第二游戏」保持未完成。
- **无真值口径不准进，不从像素猜对象**：声明了 `screenLevel`/`engineLevel` 但本机无对应适配器时，显式 `GROUNDING_UNAVAILABLE` 并停止该道，不用截图推断状态或对象。
- 本骨架**不改 oracle / repair / 判定层**，**不宣称 Unity / Unreal / Godot 已接入**；`EngineAdapter` 的实现与注册只是接入契约验证，距离真实游戏品类接入仍需完成上述 7 项前置与状态契约泛化（C 方案）。
