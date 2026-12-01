# 价值口径汇总（value）

> 2026-11-12 新增。只读命令：从现有 `runs/` 账本拼出「缺陷漏斗 + 覆盖 + 回归拦截 + 每缺陷调用成本」，
> 给社区提交一个量化钩子，直接回答「ROI 不清晰」这一虎。**不新增事实、不重跑任何测试、不写历史产物**，
> 符合 L0→L1→L2：`runs/<id>/` 是证据（L0），`value.json` 是可复算账本（L1），人话输出只是渲染。

## 1. 为什么是这四个口径

行业分析里「四大拦路虎」的第四虎是 ROI 不清晰：Agent 项目讲得出演示，讲不出每个缺陷花了多少钱、
拦下了多少回归。本工具不编金额，但能把**已有的**证据拼成四个可复算的数：

| 口径 | 回答什么 | 数据来源 |
|---|---|---|
| 缺陷漏斗 | 发现 → 重放一致 → 最小化 → 固化，每一步剩多少 | 直接复用看板 `funnel` 卡（同一公式、同一样本），另加缺陷链 reach 分布 |
| 覆盖 | 人工分母下真实走到多少格 / 动作 / 交互对象 | 直接复用看板 `coverage` 卡（含 pedigree），不另算一套 |
| 回归拦截 | 对上一轮账本，回归 / 修复 / 无变化各多少 | `--baseline` 时复用看板六态比较；另报重放 pass/fail/unknown 与已固化链数 |
| 调用成本 | 确认一个缺陷平均花多少次模型调用 | 逐个读 `case-*/result.json` 的 `modelCalls` 与 `status`，每个数带 runId + 文件 + sha256 |

漏斗与覆盖**不另算一套口径**：value 与看板读同一份账本卡片，两个命令的数字永远对得上。

## 2. 用法

```powershell
npm run cli -- value --limit 1000
npm run cli -- value --project grid-fixture --build f1322382
npm run cli -- value --baseline runs/dashboard-1794444380829/ledger.json
npm run cli -- value --json
```

- `--limit`（默认 200，1..5000）、`--project`、`--build`、`--baseline` 与看板同一套语义；
  非法 limit / 基线沿用 `DASHBOARD_LIMIT_INVALID` / `DASHBOARD_BASELINE_INVALID` / `DASHBOARD_BASELINE_OUTDATED`，不新增错误码。
- 产物：`runs/value-<时间戳>/value.json` + `value.sha256`（两件套，与看板三件套同纪律）。
- **退出码恒 0**：这是汇总不是门禁。要判红用 `dashboard --baseline` / `review` / `check`。
- `value-*` 目录自身归 `info` 类（与 `dashboard-*` 一样），不参与任何判定。

## 3. 口径纪律（反幻觉五条的延伸）

1. **缺数据写 null（未提供），不写 0。** 空语料时四个口径全部 unverified；0 是结论，「没跑」不是。
2. **不给残缺合计。** 任一 case 的 `result.json` 读不到或 status 不合法 → 确认缺陷数与调用总数记未提供；
   任一 case 缺 `modelCalls` → 调用总数记未提供。逐 run 的原始值仍在 `samples` 里带 sha256，可自行复算。
3. **金额永远 null。** 本机没有价格表，不编单价、不编 ROI 金额。每缺陷调用次数是 ROI 原料，不是钱；
   有价格表后由人乘，工具不替人报价。
4. **成本口径只数 `case-*`。** campaign 回合与 l6 不计入；baseline 探索（`modelCalls=0`）计入运行数但不贡献调用。
   口径写在 `cost.scope` 里，不藏着。
5. **每节带 confidence：** `verified`（输入全读到）/ `partial`（有缺口但部分可读）/ `unverified`（没有输入，不下结论）。
   未提供基线时回归节是 unverified——重放计数与固化链数是事实陈述，**不是**「拦截了多少回归」。

## 4. 实测记录（2026-11-12，真实语料）

两次真实运行（语料随并发写入增长，以当次账本为准）：

| 运行 | 收集 | 漏斗 | 覆盖 | 回归 | 成本 |
|---|---|---|---|---|---|
| `runs/value-1794447351173` | 465（认不出 256） | 发现 29 → 重放一致 18 → 最小化 1 → 固化 1；链 20 条 | verified：grid-fixture 覆盖达标 | unverified（未提供基线） | case 29 / 确认 29 / 调用 0 / 每缺陷 0；repair 223（带 reproId 0） |
| `runs/value-1794447398473`（`--baseline`） | 466 | 同上 | 同上 | partial：回归 0 / 修复 0 / 无变化 1（可比 1 / 有一侧没跑 4） | 同上 |

- 第一份 sha256 `d291e1357d9489c32bd3db44b905eaec03ad83e37585dcde377e492b5dc6454d`；
  第二份 `0b0b650a9340cacef42c564b1ebea61cc0c84986fef47a4b210f57a7518780f7`。
- 抽查：`value.sha256` 与 `value.json` 字节哈希一致；29/29 个 cost sample 的 sha256 与盘上 `result.json` 逐一相符；
  223 个 repair sample 全部带 sha256；`money` 为 null。

**这组数字的诚实读法：** 模型调用 0 次不是「模型没用」，是**本机还没有配置真实模型**——29 个确认缺陷全部来自
确定性 baseline 探索。这恰好是提交材料要说的：漏斗与证据链在零模型调用下已经跑通；模型增益（L1/L2/L3）仍未实测，
等模型服务就绪后同一命令会直接给出「每缺陷调用次数」的实测值。repair 带 reproId 0 是旧产物缺口
（2026-11-12 落盘已修，见 [CONFIG-SPEC §8.1](CONFIG-SPEC.md)），旧产物保持未知、不回写。

## 5. 验证三档

- **已验证**：`npm run check` 四步全 PASS（typecheck / test 含本套件 8 条 / build / promoted）；
  真实语料两次运行（含 `--baseline`）；sidecar 与 29/29 pedigree 哈希抽查相符；
  空语料 / 损坏 result.json / 缺 modelCalls / 零确认缺陷 / 非法 limit / 非法基线六条边界单测通过。
- **部分验证**：`--project` / `--build` 过滤在 value 上未单独实测（语义与看板共用同一 `buildLedger`，看板已实测）；
  大语料（>1000 运行）未压测。
- **未验证**：真实模型调用下的成本数字（等模型服务就绪，任务 #7）；金额换算（没有价格表，永远不做）。

## 6. 明确不做

- 不编金额、不编单价、不给「预计节省 X 元」——没有价格表就没有金额。
- 不重跑测试、不新增事实：value 只拼现有产物；要新证据去跑 explore / coverage / dashboard。
- 不回写历史 `runs/`；不替人裁决缺陷是否修好（那是 review 的事）。
- 不当门禁：退出码恒 0，不装绿也不装红。