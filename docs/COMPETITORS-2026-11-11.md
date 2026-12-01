# PlayRaanger 商业竞品核验与学习表

核验日期：2026-11-11。仅以实际读取的官方站点、官方文档和公开案例为依据。没有获取或推断竞品收入、利润、ARR、付费客户数量。官方客户/节省数据是供应商披露，不是独立审计；公开报价不证明实际成交。

## 1. 对标链接

| 产品 | 已核验入口 | 能学什么 | 不能误读 |
|---|---|---|---|
| GameDriver | https://gamedriver.ai/ ; https://www2.gamedriver.io/en-us/pricing | 自动化维护、跨平台 SDK/CI、按项目合作、QA 服务化 | 新官网 QaaS 与旧价格页并存，不能合并成统一现价 |
| modl.ai | https://modl.ai/ | 上传构建、自然语言任务、低侵入、视频/日志/性能与缺陷报告 | 公开无 SDK 方案是厂商能力陈述，需要自己试用；不据此承诺我们也能 |
| nunu.ai | https://nunu.ai/ ; https://docs.nunu.ai/home/next-steps ; https://dev.nunu.ai/case-studies | 探索/验证任务、可选 SDK、缺陷复核、知识库、CI、录屏 | 并非只有纯视觉；官方文档明确有额外状态/错误 hook |
| AltTester | https://alttester.com/pricing/ ; https://alttester.com/terms-and-conditions/ | Unity 对象可定位、检查器/录制、开发者采用与团队付费边界 | 旧 AltUnity 文档的开源描述不能覆盖今天所有 SDK/桌面组件 |
| Regression Games | https://regression.gg/ ; https://docs.regression.gg/changelog | Unity SDK、回放/校验、live reload、bot 开发 | 官网 marketplace 标 coming soon，不应算已交付生态；未核实成熟商业规模 |
| PlaytestCloud | https://www.playtestcloud.com/ ; https://www.playtestcloud.com/pricing ; https://www.playtestcloud.com/facts | 真人招募、研究问题驱动、录像/转录/分析、团队协作与服务 | 相邻赛道，不是纯自动 QA；不能用 AI 测试替代真实玩家理解/感受 |

## 2. 定价与商业证据，分开看

### GameDriver

旧官方项目价格页列 Starter 从 5 节点、每节点每月 200 美元、按年计费开始。5×200=每月等值 1000 美元，全年 12000 美元；不是月付自由取消。该页同时给独立开发者/教育研究者免费途径。

新官网主推 QaaS：供应商人员编写/运行/维护测试、持续交付问题，订阅服务与纯软件许可分开。新站有匿名 NDA 客户类别与三年服务叙述，但身份、合同金额和节省未独立核实。

判断：采购方会为运行和维护承担付费；不能把旧 Starter 节点价当新 QaaS 服务价，也不能从匿名案例推算利润。

### modl.ai

官网描述：无代码 hook 上传构建、自然语言任务、自动执行、视频/日志/性能和问题报告。本轮未确认公开可直接购买的统一价目，所以报告为询价，而非“免费”或擅造价格。

判断：首份结果前的接入阻力至关重要；但低侵入与结构化深校验可以是两种清楚区分的模式。

### nunu.ai

官方文档展示缺陷被人工判为真问题、测试需更新、非问题，后续匹配已审阅记录；知识库可提供设计规则；可选 SDK 能提供额外状态和错误。

供应商 Stormforge/Roboto 案例宣称约 5 小时接入、400+ 测试、每月回收 160 QA 小时。不同页面把 400+ 写成自动测试/每月测试，故不要据此推精确测试频率或泛化 ROI。

二次核验官网已明确写固定订阅费 + 可变用量，usage 起价 **0.60 美元/分钟**，套餐需定制报价。不能写成完全没有公开用量价，也不能把起价当总月账单。

案例证明供应商提出了实际落地叙述，不是我们已达到同等效果或独立验证其节省。

### AltTester

本轮官方价格页展示 Free、Starter、Team、Enterprise 分层。搜索可读正文显示 Starter 月付 140 美元、年付月等值 116 美元，Team 月付 370 美元、年付月等值 308 美元；企业询价。价格页按连接数、平台和版本授权有额外条件，购买前应在当前选项下确认，不把历史 Inspector 单组件价格和全套套餐合并。

新旧版本授权描述不同，具体使用权需按当次方案确认。当前条款区分开源组件和专有组件，不能统称整个平台开源。

判断：可以学习“检查器与对象定位降低脚本维护成本”，不能直接照搬其授权或品牌。

### Regression Games

官网提供 Unity bot 状态/动作、回放、校验、CI 与实时重载。marketplace 仍为 coming soon；本轮没有核实其收入、付费规模或当前统一价目。

判断：可用作技术/接入体验对标，证据不足以称其已是盈利规模化标杆。

### PlaytestCloud

官方报价页同时列全平台和 Mobile/PC 的 Professional 方案；页面含月等值价格、年开票和 Video Token 额度/加购机制。本报告不把切换选项对应的多个价额混写成单一最低成本。

官方 facts 页自报 5000+ 公司使用过产品、120 万+ 已验证参与者，并点名 Ubisoft、Atari、网易、Big Fish、Owlcat 等；官网又用 50/100 家最高收入手游工作室的口径。两种分母不一样，也均为供应商自报，不是经审计的当前付费客户数或营收。真人测试与访谈对“好不好玩、是否理解”有自动化 QA 无法直接取代的价值。

判断：可以学套餐+用量、单次项目转订阅、研究服务与安全交付；不要将真人体验研究收入直接当作 AI QA TAM。

## 3. 必须纠正的旧判断

旧设计中“没有一家把证据+复现当核心”“nunu 只看像素不能解释”的表述没有足够支持，不再采用：

- modl 官方明确描述视频、日志、性能与详细问题报告。
- GameDriver/Regression Games 明确有回放与验证。
- nunu 有 bug review、知识库和可选 SDK 状态支持。

因此，“有证据链”是准入基础，而不是独占护城河。应把差异收敛到某一种客户的接入速度、误报维护、保密部署和具体故障解决率。

## 4. PlayRaanger 值得学习的优点与实际改法

1. 低门槛：10 分钟内对客户自有支持构建完成明确 smoke 测试；无桥只做巡检，不假称完整状态覆盖。
2. 稳定对象：游戏侧稳定 ID、构建 ID、可控检查点，减少坐标脚本；需要专门 SDK，而不是让模型自己猜一切。
3. 人工复核：真问题/测试过期/预期行为三分，保留版本与审批理由；下一轮降低重复误报，不能删掉历史。
4. 交付服务：首批客户由我们接入和维护，合同固定支持范围；发现维护负担后再产品化。
5. 录像/截图下钻：从项目->构建->测试->失败步骤->原始证据->回归结果，避免只显示一个总分。
6. 明确限额：项目数、worker 并发、保留期、执行分钟与模型额度，不卖未计成本的“无限”。
7. 结果分域：功能正确、性能稳定、资源/视觉契约、真实体验分别验收，不把它们合成一个不透明 AI 分数。

这些是学习后形成的设计建议，不是本轮已实现的新功能。

## 5. 本轮直接核验的补充来源

- GameDriver QaaS 官方说明：`https://gamedriver.ai/`，固定周期测试和维护服务；旧方案页 `https://www2.gamedriver.io/en-us/pricing` 的节点价不与它混算。
- modl 官方产品说明：`https://modl.ai/`，正文明确 screenshots、video、logs、performance、bug reports。
- nunu 官方起价：`https://nunu.ai/`，fixed subscription fee plus variable usage，usage starts at $0.60 per minute。
- nunu Bug Review：`https://dev.nunu.ai/review-tasks`，confirmed bugs、tests need updates、expected behavior 分开处理。
- AltTester 官方定价与条款：`https://alttester.com/pricing/`、`https://alttester.com/terms-and-conditions/`。
- PlaytestCloud 官方报价与规模口径：`https://www.playtestcloud.com/pricing`、`https://www.playtestcloud.com/facts`。
- Regression Games 官网与文档：`https://regression.gg/`、`https://docs.regression.gg/changelog`，适合技术比较，商业规模未核实。

可靠性仍有限：价格/套餐可变，案例多为厂商自己的叙述。本轮没有获得独立财务证据，不能把任何一个产品的“真实存在”“客户 logo”“报价”写成稳定盈利已证明。
