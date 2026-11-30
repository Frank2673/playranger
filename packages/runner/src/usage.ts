import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** 与 package.json 同源，避免 CLI 版本号漂移。 */
export const VERSION: string = (JSON.parse(
  readFileSync(join(projectRoot, "package.json"), "utf8"),
) as { version: string }).version;

/**
 * CLI 命令清单（单一事实源）：帮助文本、文档校验脚本、docs 测试都读这里，
 * 避免"文档里写了但命令不存在"。
 */
export const knownCommands = [
  "demo", "doctor", "config", "errors", "list", "clean",
  "session-history", "session-resume", "linkage",
  "explore", "campaign", "replay", "report", "repair", "reflect",
  "determinism", "tune", "l6", "repro", "ingest", "derive", "perf-gate", "glyph-audit",
  "contrast-audit", "pseudo-audit", "dashboard", "value", "review", "import", "external-session",
  "preflight", "evaluate-model",
  "capture-visual", "visual-agent", "visual-matrix", "visual-review", "check-change",
  "asset-truth", "coverage", "impact", "asset-closure", "preflight-rules", "preflight-budget", "preflight-diff",
  "preflight-suite",
  "patrol", "docs-snapshot", "docs-history", "docs-restore-copy", "project-memory", "memory-auto", "memory-undo", "memory-watch", "memory-gc",
  "help", "version",
] as const;

export const usageText = `PlayRaanger — 游戏设计开发自动化测试 Agent
CLI 兼容名：PlayRanger ${VERSION}

用法：npm run cli -- <command> [options]

常用
  demo [--json]            一条命令跑完 探索 → 回放 → 修复；默认先打人话总结，--json 只输出 JSON
  doctor                   能力边界与当前配置（JSON）
  config                   显示生效配置与来源（CLI / .playrangerrc.json / 默认）
  errors [--json]          错误码表 + 每个码的「下一步做什么」
  list [--limit N]         列出最近的 runs 目录（--json 输出机器可读；--rebuild 写 index.json）
  clean [--days 7] [--keep 5] [--yes] [--include-sessions]
                           清理旧产物：默认只预览，--yes 才删除（永远保留最新 keep 个）
                           session 目录默认豁免；--include-sessions 才纳入清理
session-history [--limit N] [--state <s>] [--game <id>] [--json]
                           只读历史摘要：扫本机 runs 的 session 目录；旧数据只读推导，不伪造 SessionView
session-resume --id <session-id> [--json]
                           新 attempt 恢复中断会话：保留已提交步骤，不重置预算，不执行未确认动作
linkage (--session <id> | --all) [--json]
                           新会话证据的独立关联视图（保持分区）：只读推导 caseLinks/defectLinks、
                           哈希校验、两重放协议分开；不并入旧漏斗、不相加、不回填伪身份

探索与证据
  explore --provider baseline|model [--scenario <s>] [--game <id>]
  campaign --provider baseline|model [--scenario <s>] [--game <id>]
  replay  --case <dir>     固定动作回放（不调用模型）
  report  --case <dir>     打印证据包内的报告
  repair  --case <dir> [--provider model]
  reflect --case <dir> [--baseline <dir>] [--json]
                           L5 反思：失败断言按 ruleId 聚类 + 跨 run 回归（新增/已修复/仍在/未复检）+ 重试建议
                           只读结构化断言，不调用模型、不编造严重度、不自动重跑；检查面不一致不算已修复
  determinism [--scenario <s>] [--game <id>]
  tune [--seed N] [--game <id>]

模型与视觉（未配置时明确 blocked，不伪造结论）
  preflight                核对模型服务健康状况
  evaluate-model [--repeats 1..3]
  capture-visual --url <explicit-url> [--actions <json>] [--ready <text>]
  visual-agent --game grid-lab|signal-sort --fixture <profile-fixture> --seed 1..9999
               --arm baseline|vlm --url <explicit-local-url> --output <runs/new-dir> [--json]
               [--task "<与 Profile 一致的任务>"] [--timeout 300000]
               [--max-actions 24] [--max-frames 200] [--headed] [--browser-channel <name>]
                           双游戏 Profile 单跑：预算固定 24 动作 / 200 帧 / 300s；
                           --task 只接受与 Profile 任务逐字一致的旧写法，不一致即拒绝
  visual-agent --task "<已批准任务>" [--fixture normal|duplicate-reward|blocked-route]
               [--target browser|windows] [--provider baseline|model]
               [--url <explicit-local-url>] [--output <runs/new-dir>]
               [--timeout 60000] [--max-actions 24] [--max-frames 240] [--json]
               browser 默认 headless；--headed 显示窗口；--browser-channel <name> 选浏览器
               windows 必须 --windows，并二选一 --window-title <精确标题> / --region-json <json>
                           纯 screenshot-only：不读 DOM、无障碍树、storage、canvas、脚本、桥或游戏内存
                           产出 report.json/report.md/actions.jsonl/frames/manifest.json；模型失败不回退规则
                           本机 Grid Lab 1440x1050 校准；真实 VLA/VM/Windows 原生执行未因此自动验证
  visual-matrix --output runs/<new-dir> [--resume]
               [--games grid-lab,signal-sort] [--seeds 1-12] [--providers baseline,vlm]
               [--url <explicit-local-url>] [--headed] [--browser-channel <name>] [--json]
                           2 游戏 × 12 种子 × 2 臂 = 48 次串行配对；奇种子跑缺陷夹具，偶种子跑 normal；
                           默认拒绝覆盖已有产物；--resume 只复用 report.json + manifest.json 完整的运行；
                           输出 matrix.json / summary.json / summary.md（Wilson 95% 精确分子分母）
  visual-review --case <dir> --contract <json> [--asset-ledger <runs/asset-truth-id>]
                           视觉结论出来后立刻做 X3 互证：只有被工具级证据独立支持的才判「可立项」
                           佐证不了 = UNVERIFIED（不立项，也不等于没问题）；相反证据 = CONFLICT，两边并排交人裁决
                           不给 --asset-ledger 就没有任何工具级证据，所有结论一律「佐证不了」
  check-change --contract <json> --proposal <json>

资产真值与精确指向（C8，全程确定性，不调用模型）
  asset-truth --contract <json> [--baseline <runs/asset-truth-id>] [--json]
                           逐对象判定「契约要求美术 / 实际接到什么」，产出跨构建可 diff 的台账
                           契约违反一律 FAIL，不降级为 WARN；契约由人写，工具不裁决美术风格
                           查不了就是 UNVERIFIED（也置红）：不把「没验」当「没问题」
                           无 T2/T3 接地时显式输出 GROUNDING_UNAVAILABLE 并停止，不从像素猜对象
  asset-truth --contract <json> --approvals <json>
                           债务棘轮：获批的已知欠债不再置红，只有新增 / 形态变化 / 到期才红
                           不能批准「查不了」，不能预先批准，单条最长 365 天，契约一改旧批准全废
  asset-truth --contract <json> --approvals-draft
  asset-closure --project-root <dir> --scan <rel,rel> [--index-package-cache]
                           Unity .meta GUID 引用闭包（只读；拒绝符号链接逃逸）
                           只出草稿 approvals.draft.json；草稿不被接受，必须由人补理由与到期日
  preflight-rules --project-root <dir> --rules <pack.json>
                           配置不变量：tag / 层表 / 碰撞矩阵 / WebGL 剥离保留项，规则是数据
                           只读 TagManager.asset、DynamicsManager.asset、Assets/link.xml
                           缺文件判失败（不把「没验」当「没问题」）；high 置红，medium 只报告
  preflight-budget --plan <plan.json>
                           资产清单 → 预测包体 MiB 并判是否超预算；只做预测，以构建实测为准
  preflight-diff --baseline <dir> --current <dir>
                           三类体检产物的增量报告：新增 / 仍在 / 已消失 / 变化；检查面不一致不给「已修复」
  preflight-suite --project-root <dir> [--rules <pack>] [--scan <rel,rel>] [--plan <plan>]
                  [--baseline <dir>] [--max-seconds 60]
                           一条命令跑三阶段并汇总；任一 FAIL / 超时 / 不可比都算阻塞

覆盖与影响面（C9 前置，全程确定性，不调用模型）
  coverage --scope <json> --inputs <run-dir|file,...> [--json]
                           覆盖率账本：分母由人在 --scope 里写死，工具只把轨迹里真实
                           到过的格子 / 动作 / 交互对象求并集，再除以人的分母
                           轨迹走到声明外的东西 = 范围与轨迹不符（置红），不偷偷改分母
                           只有 repro 轨迹（不存状态）时格子覆盖报 UNVERIFIED，不报 0%
  impact --scope <json> --files <a.ts,b.ts,...> [--json]
                           影响图 / TIA：用 TypeScript 编译器扫 import 边做逆向闭包
                           分别报「运行期要重跑哪些测试」与「类型检查连带多少模块」
                           非字面量 dynamic import 显式记 UNRESOLVED：此时必须跑全量，
                           并拒绝宣称「漏选 = 0」

真实构建
  l6 --url <explicit-local-url>    可选旧游戏用例，不代表参赛工具本身
  repro replay <repro.json>        按记录逐步重放并对账状态摘要；不猜最近一次运行
  repro promote <repro.json>        固化为永久回归用例（.playraanger-local/，clean 不会删；幂等）
  repro verify-promoted            只读校验全部固化用例（check 的第 4 步，不开浏览器）
  repro dossier <runDir> [--candidates <c.json>] [--minimized <m.json>]
                           端到端报告：运行结果 + 复现 + 最小化 + 候选断言（四节）
  repro matrix <repro.json> [--repeats 2] [--platforms webgl,desktop]
                           跨端矩阵：同平台多次找 flaky、多平台比终态；PC 无状态桥会标不可用
  repro structure <repro.json> --rules <rules.json>
                           状态级结构断言：字段存在性 / 数组长度 / 离散取值 / 数值范围 / NaN；不做像素比对
  perf-gate --input <series.json>
                           性能守门：p95 + 卡顿帧 + soak 内存斜率 + 最差分段；平均帧不作判据
  glyph-audit --charset <charset.txt> --source <语料文件,...>
                           字形覆盖：拿构建期字符集清单扫语料，缺字即红（不信运行时回退）
  contrast-audit --input <pairs.json>
                           对比度语义：文本用 WCAG CR，大色块用 ΔL*（暗色之间 CR 会失真）
  pseudo-audit --input <strings.json>
                           伪本地化：+35% 膨胀后按 maxChars 判是否溢出；纯文本计算
  dashboard [--limit 200] [--out <file.html>] [--project <id>] [--build <hash|commit前缀>]
                           静态看板：runs/ → ledger.json（L1，可复算）+ index.html（L2，只渲染）
                           每个数字带 runId/字段/sha256；缺数据写「未提供」，样本 <2 标不可比
                           --project/--build：只看这个项目/构建；认不出身份的运行单独报数，不悄悄算进来
  dashboard --baseline <runs/dashboard-*/ledger.json|看板目录>
                           基线比较：同项目同检查面的最新判定 → 回归/修复/无变化/不可比/有一侧没跑/判不出
                           规则版本、资产契约或覆盖率范围变了就判不可比；比出回归时退出码 1
  value [--limit 200] [--project <id>] [--build <hash|commit前缀>] [--baseline <ledger.json|看板目录>] [--json]
                           价值口径汇总（只读）：缺陷漏斗 + 覆盖 + 回归拦截 + 每缺陷调用成本
                           全部从现有 runs/ 账本拼出，不新增事实；漏斗/覆盖直接复用看板卡片
                           缺数据写「未提供」；金额一律未提供（没有价格表不编单价）；退出码恒 0
  review --list [--limit 500] [--project <id>] [--build <hash>]
                           列出可审的缺陷链（与看板同一套 runs 归集口径），不写任何文件
  review --chain <reproId> [--out <file.html>] [--baseline <ledger.json|看板目录>]
                           人机审查台：把一条缺陷拆成 6 个关卡（记录/重放/最小化/修复/回归/固化）
                           每关两轴分开报：主张成立吗（pass/fail/unknown）× 证据够不够（已验证/部分验证/未验证）
                           每关带证据格（runId + 文件 + 字段 + sha256）与反证（什么会推翻它，查没查过）
                           缺证据写「未提供」，不猜；反证命中或主张不成立时退出码 1
  review --chain <reproId> --record <review-record.json>
                           回流人工裁决：页面生成的 JSON 由人存盘，这里校验后并回账本
                           一关一票，裁决必须指认真实证据格，驳回必须写理由
                           证据变了（reviewSha256 不符）旧裁决自动失效，不拿旧章盖新证据
  import <https://game-url> [--timeout ms] [--health-only] [--make-repro]
                           一键导入：健康→能力→就绪三探；state-ready / patrol-only / blocked 三档
                           默认只探测、不执行任何动作。--make-repro 会对自带桥页面真实执行最多两步并写新 runs 目录，
                           属授权外部页实测/巡检级证据，不构成确定性闭环成绩、不冒充本地夹具的可复现结论。
                           非本机页需 PLAYRANGER_ALLOW_EXTERNAL_EXECUTION=1 且为 https；本机 loopback 默认允许。
                           可选白名单：设 PLAYRANGER_ALLOWED_EXTERNAL_HOSTS=<host|host:port,...> 后，
                           非本机主机必须在名单内才允许真实执行；未设白名单时维持 env+https 两道闸不变。
                           授权结果写进产物的 execution-authorization 检查项，可查「为什么允许执行」。
  external-session --url <https://game-url> [--steps 12] [--time-ms 60000]
                           有界多步试玩（机制验证版）：对自带 PlayRanger 桥的授权页面逐轮从 legalActions
                           选一个动作执行并采样观测，步数与时长有硬上限（默认 12 步 / 60s），逐行落盘哈希链。
                           只记录步骤与观测，不接 oracle / repair / 违规判定——
                           有界试玩记录，非 oracle 判定，非确定性闭环；无桥时 blocked（BRIDGE_NOT_FOUND），不冒充。
                           授权与 import --make-repro 同一闸：env + https + 可选主机白名单。
  ingest <artifact.json|日志文件>    日志摄入：console/引擎日志 → 事件 id + 顺序时间线（不存原文）
  derive <signal.json>              信号 → 候选断言与修复提示（error 判阻断，warn 仅提示）
  repro minimize <repro.json> [--mode deep|prefix] [--max-evaluations N]
                           deep：删中间步骤 + 压缩 prepareMs，删完重录并重放验证；prefix：只截最短前缀

独立项目巡检与本地保护
  patrol --plan <json> [--url <explicit-local-url>] [--baseline <runs/patrol-id>] [--dry-run]
                           显式项目/构建、操作/断言、资源与运行错误、截图、基线差异；非 AI
                           --dry-run：不开浏览器，只校验计划、报告预算余量与告警，并检查 --baseline 能否对照
                           计划可选字段：urlParams（query 键白名单，query 参与计划哈希）、
                           capture（额外保存脱敏报错摘要）、perf（帧时间采样；软件光栅化只记录不判红）
  docs-snapshot --project-id <id> --project-root <dir> --files <doc.md,doc.txt>
  docs-history --project-id <id> --project-root <dir>
  docs-restore-copy --project-id <id> --project-root <dir> --snapshot <id>
                           仅导出新的恢复副本，不覆盖原文件；未快照内容不能找回
  project-memory --project-id <id> --project-root <dir>
                           只列本地工具记录，不是模型训练；保护库不属于 runs 清理范围
  memory-auto --project-id <id> --project-root <dir> --files <a.md,b.md>
                           内容没变就不新增快照（自动触发的去重入口）
  memory-undo --project-id <id> --project-root <dir> --files <a.md> [--apply]
                           回滚到上一个快照：默认只导出副本，--apply 才写回（写前三道校验）
  memory-watch --project-id <id> --project-root <dir> --files <a.md,b.md>
               [--seconds 30] [--once]
                           监视删除/覆盖并提醒（只读、不自动恢复）；有事件退出码 1
  memory-gc --project-id <id> --project-root <dir> [--keep 20] [--yes]
                           回收旧快照与无引用对象：默认 dry-run，永不删最新 N 个

选项
  --game <id>              grid-fixture（默认）| grid-maze
  --scenario <s>           normal | duplicate-reward | blocked-route
  --provider <p>           baseline（默认）| model
  --scope <json>           coverage / impact 的范围声明（由人写，工具不推断）
  --inputs <a,b>           coverage 的轨迹来源：run 目录或 result.json / repro.json
  --files <a,b>            impact 的改动文件（相对仓库根）
  --json                   demo / list / determinism / explore / campaign / tune / clean / errors / coverage / impact / dashboard / value：只输出 JSON
  --id <session-id>        session-resume 指定要恢复的会话
  --state <s>              session-history 按状态过滤
  --include-sessions       clean 时把 session 目录也纳入清理（默认豁免）
  --verbose                出错时打印堆栈（默认只打印错误码 + 下一步）
  -h, --help               打印本帮助
  -v, --version            打印版本

退出码：0 = 通过；1 = 失败/阻塞；2 = 证据不足；3 = 停止/非法参数。
其他命令沿用 0/1；visual-agent 使用 0/1/2/3，原因见输出。
`;
