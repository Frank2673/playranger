/**
 * 错误码表（2026-11-20）。
 *
 * 每个码配一句「下一步做什么」——用户在终端里最需要的不是错误名，而是接下来敲什么。
 * 只收录代码里真实会抛出的码（由 `tests/errors.test.ts` 反向校验，防止表与代码漂移）。
 */
export const errorHelp: Readonly<Record<string, string>> = {
  SESSION_NOT_FOUND: "该任务不在当前服务进程中；重启后的原始记录仍在 runs/session-*。",
  SESSION_BUSY: "已有一个任务执行中；等待或显式取消后再启动。",
  SESSION_HISTORY_LIMIT: "当前进程已达到 30 个会话的内存历史上限；保存证据后重启控制服务。",
  // 会话中断恢复与历史查询（新 attempt 语义）
  SESSION_NOT_RESUMABLE: "会话已到终态或磁盘记录不完整，不能续跑；原始证据仍可用 session-history 只读查询。",
  RESUME_STATE_CONFLICT: "恢复前提不成立（构建哈希/模型/状态与游标不一致）；不跨构建或跨模型恢复，用原配置重新启动新会话。",
  RESUME_BUDGET_EXHAUSTED: "剩余的会话预算（时间/动作/模型调用）已耗尽，无可续跑额度；请新开一个会话。",
  SESSION_FILE_TOO_LARGE: "会话记录文件超过读取上限，已拒绝以防误读；检查 runs/session-* 是否被异常写入。",
  SESSION_ID_REQUIRED: "恢复需要显式 --id 指定会话；先用 session-history 查到 session id。",
  // 新多轮关联视图（保持分区，独立推导）
  LINKAGE_TARGET_REQUIRED: "关联推导需要 --session <id> 或 --all；先用 session-history 查到 session id。",
  LINKAGE_ARG_CONFLICT: "--session 与 --all 不能同时给出；二选一。",
  INVALID_LINE: "审计流水里有无法解析的行（可能是半写尾行）；该行不会被当作已执行。",
  JSON_REQUIRED: "控制接口写请求需要 Content-Type: application/json。",
  CONTROL_BODY_TOO_LARGE: "控制请求超过 16KB，缩小任务参数；图片不由该接口直接上传。",
  // 复现契约（T2.1，2026-11-11）
  REPRO_INVALID: "复现记录不合格：按报错里的字段路径修正；字段表见 docs/CONTRACT-repro.md。",
  REPRO_LEAK_PATH: "记录里出现了本机绝对路径；改成项目内相对路径或脱敏后再保存。",
  REPRO_LEGACY_SAMPLE_MISMATCH: "这条复现记录是 0.1 旧采样口径（等状态变化），不得与 0.2 稳定采样口径混比；请用 l6 重新录制后再对账，旧记录会保留。",
  EXPLICIT_REPRO_REQUIRED: "重放需要显式给出 repro.json 路径：`repro replay <repro.json>`，不猜最近一次运行。",
  MINIMIZE_GOAL_UNKNOWN: "这条记录没有可识别的目标（ruleIds 里没有 l6.sequence_valid / l6.decoy_trap）；最小化不猜目标。",
  PROMOTED_REGISTRY_INVALID: "固化注册表损坏；先核对 .playraanger-local/repro-registry.json，不要直接覆盖。",
  PROMOTED_FILE_MISSING: "固化的记录文件缺失；从原 runs/ 目录重新 promote，不要手工拼路径。",
  PROMOTED_ID_MISMATCH: "固化文件内容与 id 摘要不一致（可能被改动）；重新固化或回滚该文件。",
  EXPLICIT_INGEST_REQUIRED: "摄入需要显式给出 artifact.json 或日志文件路径：`ingest <路径>`。",
  INGEST_EMPTY_INPUT: "摄入结果为空：该 artifact 没有 diagnostics.console，或日志文件没有非空行。",
  EXPLICIT_SIGNAL_REQUIRED: "派生需要显式给出 signal.json 路径：`derive <signal.json>`。",
  SIGNAL_TIMELINE_MISSING: "该文件没有 timeline 数组；先用 `ingest <artifact>` 生成 signal.json。",
  CLOSURE_PROJECT_REQUIRED: "引用闭包需要 --project-root 指向 Unity 项目根（只读，不会修改项目）。",
  CLOSURE_SCAN_REQUIRED: "引用闭包需要 --scan 显式列出要检查的引用文件（逗号分隔，项目内相对路径）。",
  PREFLIGHT_RULES_PROJECT_REQUIRED: "配置不变量检查需要 --project-root 指向 Unity 项目根（只读）。",
  PREFLIGHT_RULES_PACK_REQUIRED: "配置不变量检查需要 --rules 指定规则包 JSON（规则是数据，不写死在代码里）。",
  PREFLIGHT_RULES_PACK_INVALID: "规则包结构不合法：按报错里的字段名修 JSON（schemaVersion 必须是 1）。",
  BUDGET_PLAN_REQUIRED: "包体预测需要 --plan 指定资产清单 JSON（宽高/格式/顶点数，别让工具猜）。",
  BUDGET_PLAN_EMPTY: "资产清单是空的：没有任何条目就没有可预测的增量，不当作通过。",
  BUDGET_FORMAT_UNKNOWN: "贴图格式不在已知表里（bc1/bc7/astc_*/rgba32 等）；补格式或改用已知名称。",
  DIFF_DIRS_REQUIRED: "增量对比需要 --baseline 与 --current 两个体检产物目录。",
  DIFF_NO_EVIDENCE: "两个目录里都没有可对比的产物（report.json / closure.json / budget.json）；先跑体检。",
  SUITE_PROJECT_REQUIRED: "体检套件需要 --project-root 指向被测项目根（只读）。",
  SUITE_NO_STAGE: "体检套件至少要启用一个阶段：--rules、--scan、--plan 三选一以上。",
  MEMORY_NO_SNAPSHOT: "还没有任何快照；先 docs-snapshot 或 memory-auto 建一份。",
  MEMORY_NO_PARENT: "最新快照没有父快照，无法回滚到「上一个版本」；只能导出当前快照。",
  WATCH_DURATION_INVALID: "监视时长必须在 0–3600 秒之间；默认 30 秒，别把它当常驻进程。",
  MATRIX_PLATFORM_UNKNOWN: "矩阵里没有可识别的平台；可用值：webgl、desktop（后者当前无状态桥，会标不可用）。",
  STRUCTURE_RULES_REQUIRED: "结构断言需要 --rules 指定规则 JSON（要检查哪些字段由人写，工具不猜）。",
  STRUCTURE_NOT_READY: "结构断言执行时没等到就绪（legalActions 为空）；先确认真实构建能进关。",
  PERF_INPUT_REQUIRED: "性能守门需要 --input 指定序列/聚合 JSON（帧时间、内存、预算）。",
  PERF_INPUT_EMPTY: "输入里既没有 frames 也没有 aggregates；没有帧数据就不下性能结论。",
  GLYPH_CHARSET_REQUIRED: "字形审计需要 --charset 指定构建期导出的字符集清单（如 UIFontSC.charset.txt）。",
  GLYPH_CHARSET_INVALID: "字符集清单里没有 chars= 行；确认是 subset_font.py 产出的文件，不要手工改。",
  GLYPH_SOURCES_REQUIRED: "字形审计需要 --source 列出要扫的语料文件（逗号分隔）。",
  CONTRAST_INPUT_REQUIRED: "对比度审计需要 --input 指定颜色对 JSON（fg/bg/kind）。",
  PSEUDO_INPUT_REQUIRED: "伪本地化审计需要 --input 指定文案 JSON（key/text/maxChars）。",
  IMPORT_URL_REQUIRED: "导入需要显式给出游戏链接：`import <https://...>`。",
  IMPORT_URL_SCHEME_UNSUPPORTED: "只支持 http(s) 链接；本地构建请先起静态服务再导入。",
  EXTERNAL_EXECUTION_REQUIRES_EXPLICIT_CONSENT: "--make-repro 对非本机页真实执行需显式授权：设 PLAYRANGER_ALLOW_EXTERNAL_EXECUTION=1 且页面为 https；机制验证版默认只绑定本机 loopback 自建桥页面，不执行真实社区链接。",
  EXTERNAL_EXECUTION_REQUIRES_TLS: "获准的外部页真实执行必须使用 https，不接受明文 http；本机 loopback 不受此限。",
  EXTERNAL_EXECUTION_HOST_NOT_ALLOWED: "目标主机不在真实执行白名单内：把主机或 host:port（与 URL 实际 host(:port) 精确一致）加进 PLAYRANGER_ALLOWED_EXTERNAL_HOSTS（逗号分隔）后再试；不设白名单时维持 env+https 两道闸。",
  EXTERNAL_SESSION_URL_REQUIRED: "external-session 需要显式给出游戏链接：--url <https://...>。",
  EXTERNAL_SESSION_URL_SCHEME_UNSUPPORTED: "只支持 http(s) 链接；本地构建请先起静态服务再开会话。",
  EXTERNAL_SESSION_STEPS_INVALID: "external-session 的 --steps 需要 1..100 的整数；默认 12。",
  EXTERNAL_SESSION_TIME_INVALID: "external-session 的 --time-ms 需要 1000..600000 的整数；默认 60000。",
  SYMLINK_ESCAPE: "扫描路径解析后跑到项目根之外（疑似符号链接逃逸）；已拒绝读取，先检查该链接指向。",
  PATROL_PLAN_REQUIRED: "巡检需要 --plan 显式指定被测项目、构建与步骤。",
  PATROL_BASELINE_INCOMPATIBLE: "基线的项目、对象类型或步骤计划不同；不能跨项目比较。",
  PATROL_BASELINE_INCOMPLETE: "基线没有完整执行，不能用缺失覆盖宣称问题已修复。",
  PATROL_EVIDENCE_MISMATCH: "巡检结果或截图哈希不一致；保留旧证据并重新巡检。",
  PATROL_BUDGET_EXHAUSTED: "巡检预算耗尽；缩小路径或调整获准预算。",
  PATROL_ASSERTION_MISMATCH: "显式断言未满足，核对同一步骤的截图与原预期。",
  ASSET_CONTRACT_REQUIRED: "资产真值需要 --contract 显式给出资产契约（由人写，工具只执行）。",
  // 覆盖率与影响面（C9 前置，2026-11-10）
  COVERAGE_SCOPE_REQUIRED: "覆盖率需要 --scope 显式给出范围声明：分母由人写，工具不推断地图。",
  COVERAGE_INPUTS_REQUIRED: "覆盖率需要 --inputs 显式给出轨迹来源（run 目录或 result.json / repro.json，逗号分隔）。",
  COVERAGE_SCOPE_INVALID: "范围声明自相矛盾：重复的格子/目标会静默缩小分母，越界格会凭空造格子；先去掉重复项与越界项。",
  COVERAGE_INPUT_NOT_TRACE: "该文件既不是 result.json 也不是 repro.json；用 run 目录或证据文件名。",
  IMPACT_SCOPE_REQUIRED: "影响面需要 --scope 显式给出图边界（sources / tests / contracts）。",
  IMPACT_FILES_REQUIRED: "影响面需要 --files 显式给出一组改动文件，不猜「最近改过谁」。",
  IMPACT_UNKNOWN_FILE: "该文件不在影响图里，也不是声明过的契约；先把它纳入 --scope 的 sources/tests，或确认路径写对。",
  IMPACT_TYPESCRIPT_MISSING: "影响面依赖 typescript（devDependency）做真实语法扫描；先 npm i，不用正则顶替。",
  IMPACT_ALWAYS_RUN_MISSING: "alwaysRun 里声明的测试不存在；先改正路径，别让必跑项静默失效。",
  IMPACT_DYNAMIC_EDGE_INVALID: "dynamicEdges 里的 from/to 落不到盘上；补的边必须是真实存在的文件。",
  DASHBOARD_LIMIT_INVALID: "看板 --limit 需要在 1..5000 之间；超过上限会静默漏数，所以直接拒绝。",
  DASHBOARD_BASELINE_INVALID: "看板 --baseline 指向的不是 PlayRaanger 账本（缺 tool/runs 字段）；给它一个 runs/dashboard-*/ledger.json 或看板目录。",
  DASHBOARD_BASELINE_OUTDATED: "基线账本是旧口径（version 不是 2），字段含义可能已经变了；重跑一次 dashboard 生成新账本再比，不拿旧口径硬比。",
  REVIEW_CHAIN_REQUIRED: "审查台要指定一条缺陷链：review --chain <reproId>。先跑 review --list 看有哪些链，不替你猜一条。",
  REVIEW_CHAIN_NOT_FOUND: "runs/ 与固化注册表里没有这个 reproId；先 review --list 核对，或调大 --limit（默认 500）。",
  REVIEW_RECORD_INVALID: "审查记录不是合法 JSON 或不符合契约（version/tool/reproId/reviewSha256/decisions）；用页面「生成审查记录 JSON」产出的原文，别手改结构。",
  REVIEW_RECORD_WRONG_CHAIN: "这份审查记录审的是另一条缺陷链（reproId 不符）；一条记录只绑一条链，不跨链复用。",
  REVIEW_RECORD_STALE: "审查记录绑定的 reviewSha256 与当前证据不符：证据已经变了，旧裁决自动失效。重新生成页面再审一次。",
  REVIEW_DECISION_DUPLICATE: "同一个关卡出现了两条裁决；一关一票，先删掉重复的那条。",
  REVIEW_BASIS_UNKNOWN: "裁决指认的证据格在该关卡里不存在；必须从页面证据表里选一格，不能凭空指认——这是防橡皮图章的硬约束。",
  REVIEW_NOTE_REQUIRED: "驳回必须写理由；只说「不行」不说「哪一格不行」，下一个人无法复核。",
  ASSET_BASELINE_INCOMPATIBLE: "基线台账的项目或契约哈希不同；判定标准变了，两次不是同一个验收。",
  ASSET_LEDGER_HASH_MISMATCH: "台账文件被改动过（哈希不符）；不要拿它当基线，重新跑一次 asset-truth。",
  // 资产债务棘轮（2026-11-10）
  APPROVALS_AND_DRAFT_CONFLICT: "一次只做一件事：要么 --approvals 核对既有批准，要么 --approvals-draft 出草稿。",
  APPROVALS_INVALID: "批准文件结构不符：以 approvals.draft.json 为底本，改 status 并补齐 reason / owner / expiresOn，字段名与类型不能改。",
  APPROVALS_FUTURE: "approvedOn 晚于今天；不认未来的批准，改成今天或更早。",
  APPROVALS_TARGET_MISMATCH: "批准文件属于另一个 targetId；批准不能跨项目复用。",
  APPROVALS_CONTRACT_MISMATCH: "契约变了，旧批准全部失效；按新契约重新出草稿，由人重新裁决。",
  APPROVALS_DUPLICATE: "同一个 objectId 批了多次；每条债只留一条批准。",
  APPROVALS_DRAFT_NOT_ACCEPTED: "工具只出草稿，不出批准：由人补 reason / owner / expiresOn，并把 status 改成 approved。",
  APPROVAL_OBJECT_UNKNOWN: "批准了本次台账里不存在的 objectId；不能预先批准还没见到的债，先跑一次 asset-truth。",
  APPROVAL_CANNOT_COVER_UNVERIFIED: "EXISTENCE_UNVERIFIED 是「查不了」不是欠债；承认欠债可以，承认「不知道」不行。",
  APPROVAL_NOT_A_DEBT: "只允许批准 CONTRACT_VIOLATIONS 里的判定；通过态不需要批准。",
  APPROVAL_EXPIRY_INVALID: "expiresOn 必须是真实存在的日期，且晚于 approvedOn。",
  APPROVAL_HORIZON_TOO_LONG: "单条批准最长 365 天；到期必须重新裁决，不能让欠债变成永久白名单。",
  APPROVAL_REASON_PLACEHOLDER: "reason 要写清「为什么可以先欠着」；占位词或重复字符会被拒。",
  VAULT_PROJECT_REQUIRED: "文档保护需要 --project-id 和 --project-root，禁止猜测项目。",
  VAULT_FILES_REQUIRED: "用 --files 指定文档相对路径，逗号分隔；不递归扫描。",
  VAULT_SNAPSHOT_REQUIRED: "先 docs-history，再用 --snapshot 选择已有快照。",
  VAULT_DOCUMENT_NOT_ALLOWED: "只允许明确的 md/txt/rst/adoc 文档；拒绝敏感命名、链接和超限内容。",
  VAULT_UNSAFE_PATH: "路径、符号链接或目录不安全；不修改权限，请选择已授权的普通项目目录。",
  VAULT_PROJECT_MISMATCH: "快照或记忆属于不同项目；不能把一个项目记录恢复到另一个项目。",
  VAULT_INTEGRITY_FAILED: "本地保护库完整性校验失败；不要覆盖或删除原文件。",
  VAULT_LIMIT_EXCEEDED: "保护库文件数量或体积超过限制；拆分明确文档列表。",
  VAULT_SENSITIVE_CONTENT: "文档可能包含凭据样式，已拒绝备份；先由你检查脱敏，不输出内容。",
  CLEAN_UNSAFE_LINK: "清理目录或候选为链接，已停止；不得沿链接递归删除。",
  // 参数与命令
  UNKNOWN_COMMAND: "运行 `npm run cli -- --help` 查看命令表。",
  UNKNOWN_OPTION: "该选项不存在；运行 `npm run cli -- --help` 查看支持的选项。",
  INVALID_ARGUMENT: "参数无法解析；检查拼写与取值，`--help` 可看用法。",
  INVALID_ARGUMENT_VALUE: "该选项需要合法值（例如 -1 会被视为非法）；换成有效数字后重试。",
  INVALID_PROVIDER: "provider 只能是 baseline 或 model；检查 --provider 与 .playrangerrc.json。",
  INVALID_SCENARIO: "scenario 只能是 normal / duplicate-reward / blocked-route。",
  INVALID_LIMIT: "list 的 --limit 需要在 1..100 之间。",
  INVALID_SEED: "tune 的 --seed 需要安全整数。",
  INVALID_DAYS: "clean 的 --days 需要 >= 0 的整数。",
  INVALID_KEEP: "clean 的 --keep 需要 >= 0 的整数。",
  INVALID_EVAL_REPEATS: "evaluate-model 的 --repeats 需要 1..3 的整数。",
  UNKNOWN_GAME: "运行 `npm run cli -- doctor` 查看已注册的 games（grid-fixture / grid-maze）。",
  UNKNOWN_TUNING_MODE: "检查代码里的 tuningModes 是否还有该 id。",
  CASE_REQUIRED: "缺少 --case；先跑 explore 或 demo 生成 runs\\case-*。",
  INVALID_DUPLICATE_FLAG: "同一个参数被写了两次（如 --limit 3 --limit 5）；只保留一次。",
  INPUT_NOT_FOUND: "输入文件不存在；检查 --case / --contract / --actions / --plan / --baseline / --snapshot 的路径（相对仓库根）。",
  INVALID_JSON_INPUT: "输入文件不是合法 JSON；先修文件内容或换一个文件。",
  CASE_AND_DESIGN_CONTRACT_REQUIRED: "visual-review 需要 --case 与 --contract 两个参数。",
  CONTRACT_AND_PROPOSAL_REQUIRED: "check-change 需要 --contract 与 --proposal。",
  EXPLICIT_GAME_URL_REQUIRED: "capture-visual 需要显式 --url（工具不会替你猜地址）。",
  JSON_INPUT_TOO_LARGE: "输入 JSON 超过上限；缩小文件后重试。",
  TASK_REQUIRED: "visual-agent 需要显式 --task；使用已批准任务文本，可先运行 npm run cli -- --help 查看示例。",
  UNKNOWN_TASK: "当前视觉 Agent 只接受已批准的 Grid Lab 任务；先核对 --task 文本，未适配的游戏不会伪装执行。",
  INVALID_VISUAL_FIXTURE: "--fixture 只能是 normal / duplicate-reward / blocked-route。",
  INVALID_VISUAL_TARGET: "--target 只能是 browser / windows；Windows 还需显式授权和精确目标。",
  INVALID_VISUAL_PROVIDER: "--provider 只能是 baseline / model；model 必须配置真实模型服务，不回退规则基线。",
  INVALID_VISUAL_BUDGET: "视觉运行预算越界：timeout 为 1..60000、max-actions 为 1..24、max-frames 为 1..1000。",
  VISUAL_URL_REQUIRED: "browser 视觉运行需要显式 --url；只接受 127.0.0.1、localhost 或 [::1]。",
  VISUAL_URL_INVALID: "视觉目标 URL 只允许本机 loopback 的 http(s)，不得含账号、密码或 fragment。",
  VISUAL_URL_NOT_APPLICABLE: "Windows 视觉运行不接受 --url；精确窗口标题与区域二选一。",
  VISUAL_OUTPUT_INVALID: "--output 必须是 runs/ 下的新目录路径，不能是绝对路径、含控制字符或目录穿越。",
  VISUAL_OUTPUT_EXISTS: "证据目录已存在；换一个 runs/ 下的新目录，保留已有证据不覆盖。",
  WINDOWS_AUTHORIZATION_REQUIRED: "Windows 截屏与输入需要显式 --windows；只操作已授权的精确窗口或区域。",
  WINDOWS_AUTHORIZATION_NOT_APPLICABLE: "browser 视觉运行不接受 --windows；该授权只用于 Windows 原生目标。",
  WINDOWS_TARGET_REQUIRED: "Windows 视觉运行必须提供 --window-title 或 --region-json 二选一。",
  WINDOWS_TARGET_CONFLICT: "--window-title 与 --region-json 不能同时使用；只指定一个精确目标。",
  WINDOWS_TARGET_NOT_APPLICABLE: "browser 视觉运行不接受窗口标题或区域；这些参数只用于 Windows 原生目标。",
  WINDOWS_REGION_INVALID: "--region-json 必须只含 x/y/width/height 四个安全整数，且 width/height 为正、坐标非负。",
  WINDOWS_TITLE_INVALID: "--window-title 必须是 1..256 个可见字符，不得含控制字符。",
  BROWSER_OPTION_NOT_APPLICABLE: "--headed 与 --browser-channel 只用于 browser 目标。",
  BROWSER_CHANNEL_INVALID: "--browser-channel 必须是 1..64 个可见字符，不得含控制字符。",

  // 配置与路径
  INVALID_CONFIG: "配置字段非法（未知字段或越界值）；对照 examples\\playrangerrc.example.json。",
  INVALID_CONFIG_JSON: "配置文件不是合法 JSON；修好或删除 .playrangerrc.json。",
  PATH_OUTSIDE_RUNS: "路径越界：只允许 runs 目录内的文件。",
  RUNS_DIR_MUST_STAY_INSIDE_ROOT: "runsDir 必须是仓库内相对目录，不能是绝对路径或含 `..`。",

  // 证据包
  FIXTURE_DISCOVERY_FAILED: "Grid Lab 夹具没有确认预置缺陷；查看本次提交的 fixture 日志，确认夹具构建与规则基线一致后重跑 npm run submit。",
  ARTIFACT_TOO_LARGE: "证据文件超过 8MB；可能不是证据包或被替换。",
  BUILD_MISMATCH: "证据包与当前游戏代码不一致；用同一构建重新生成证据。",
  ARTIFACT_HASH_MISMATCH: "证据文件被改动过（哈希不符）。",
  INVALID_FILE_INDEX: "manifest 的文件索引与证据包不一致；重新生成证据。",
  ARTIFACT_CONTENT_MISMATCH: "证据包内部字段互相矛盾；重新生成证据。",
  ARTIFACT_ACTION_MISMATCH: "actions.jsonl 与 result.json 不一致；重新生成证据。",
  INVALID_RECEIPT: "快照里的动作回执损坏或重复。",

  // 修复
  REPRODUCIBLE_DEFECT_REQUIRED: "repair 需要可复现的缺陷证据：先跑 explore 并确认 replay.reproduced=true。",
  UNSUPPORTED_REPAIR_CASE: "当前只有 duplicate-reward 场景支持修复配方。",
  PATCH_BASE_MISMATCH: "源码已变，补丁基线不匹配；重新生成证据后再修复。",
  INVALID_REPRO_ID: "源包 reproId 不合法（应为 repro- 加 8–64 位十六进制）；用 l6/repro 录制的真实 id，不手拼。",

  // 模型
  MODEL_NOT_CONFIGURED: "设置 PLAYRANGER_MODEL_URL 与 PLAYRANGER_MODEL（环境变量，不要写进配置文件）。",
  INVALID_MODEL_URL: "模型 URL 不能带账号、密码、query 或 hash。",
  REMOTE_MODEL_REQUIRES_EXPLICIT_CONSENT: "远程模型需显式 PLAYRANGER_ALLOW_REMOTE=1，并确认数据授权。",
  REMOTE_MODEL_REQUIRES_TLS: "远程模型必须使用 https。",
  MODEL_BASE_MUST_END_WITH_V1: "模型 base URL 必须以 /v1 结尾。",
  MODEL_EMPTY_RESPONSE: "模型返回空响应；检查服务是否正常，稍后重试。",
  MODEL_RESPONSE_TOO_LARGE: "模型响应超过 256KB；缩短提示或检查服务。",
  MODEL_OUTPUT_TRUNCATED: "输出被 max_tokens 截断；调大上限或简化请求。",
  MODEL_INVALID_ENVELOPE: "模型返回结构不符合 Chat Completions；确认服务兼容性。",
  MODEL_LIST_INVALID: "服务返回的模型列表结构异常；用 preflight 核对。",
  MODEL_STALE_EVIDENCE: "模型引用了过期状态；开启 L1 恢复或重新读取观测。",
  MODEL_ACTION_NOT_AVAILABLE: "模型选择了非法的动作；开启 L1 恢复或检查 legalActions。",
  REQUESTED_MODEL_NOT_SERVED: "请求的模型未在服务上加载；用 preflight 核对 model id。",

  // 预检
  SGLANG_NATIVE_INFO_INVALID: "原生 model info 结构异常；确认是 SGLang 而非仅兼容接口。",
  PREFLIGHT_EMPTY_RESPONSE: "预检返回空响应；检查服务健康与网络。",
  PREFLIGHT_RESPONSE_TOO_LARGE: "预检响应过大；可能不是预期服务。",

  // 浏览器与视觉证据
  PLAYWRIGHT_NOT_INSTALLED: "l6/capture-visual 需要浏览器：npm i -D @playwright/test 后 npx playwright install chromium，或设 PLAYRANGER_BROWSER_CHANNEL=msedge。",
  VISUAL_CAPTURE_REQUIRES_EXPLICIT_LOCAL_GAME_URL: "capture-visual 只接受显式的本机游戏地址。",
  VISUAL_CAPTURE_QUERY_NOT_ALLOWED: "采集地址不允许带 query（除工具自身参数）。",
  VISUAL_FRAME_COUNT_INVALID: "截图帧数不合法；检查 actions 文件。",
  VISUAL_DUPLICATE_FRAME_ID: "截图帧 id 重复。",
  VISUAL_INVALID_IMAGE: "图片格式不受支持。",
  VISUAL_PNG_INVALID: "PNG 结构无效。",
  VISUAL_IMAGE_TOO_LARGE: "单张图片超过上限。",
  VISUAL_TOTAL_TOO_LARGE: "图片总量超过上限。",
  VISUAL_HASH_MISMATCH: "图片哈希与记录不符。",
  VISUAL_REFERENCE_NOT_APPROVED: "参考图未经批准；先让用户确认目标/参考。",
  VISUAL_DUPLICATE_FINDING: "视觉报告里有重复条目。",
  VISUAL_FINDING_EVIDENCE_MISMATCH: "报告条目引用了不存在的证据。",
  VISUAL_SCENE_EVIDENCE_MISMATCH: "场景结论与截图证据不对应。",
  VISUAL_PRESERVATION_MISSING: "缺少「哪些必须保留」的声明。",
  VISUAL_RECOMMENDATION_OUT_OF_SCOPE: "建议超出用户批准的范围。",
  VISUAL_SUBJECT_NOT_GROUNDED: "视觉报告引用了未登记对象，不能作为定位证据。",
  VISUAL_RECOMMENDATION_FILE_LIMIT: "视觉建议的文件数量超过用户预算。",

  // 纯视觉运行服务（控制台/本地 API）
  VISUAL_RUN_ID_INVALID: "运行 ID 必须是服务返回的 36 位 UUID；只使用 /api/agent/visual-runs 返回的 id，不手拼。",
  VISUAL_RUN_CANCELLED: "运行已被取消，证据保留但不代表通过；需要结论请重新启动一次运行。",
  VISUAL_RUN_SERVICE_CLOSED: "控制服务正在关闭；等服务重启后再发起新的纯视觉运行。",

  // 执行与通用
  WALL_CLOCK_LIMIT: "本轮超时；调大 maxMs 或缩小任务。",
  CANCELLED: "用户已取消任务；已保存的证据保留，不代表测试通过。",
  PERF_COMMAND_FAILED: "冷启动测量时命令本身失败；先单独跑该命令（如 doctor）看真实报错。",
  MODEL_OR_EXECUTION_ERROR: "模型或执行出错；加 --verbose 看堆栈，先跑 doctor。",
  COMMAND_FAILED: "命令失败；加 --verbose 看细节，或先跑 doctor。",
};

/** 动态码（带 HTTP 状态）：前缀匹配。 */
const prefixHelp: ReadonlyArray<readonly [string, string]> = [
  ["SUBMISSION_", "交付验收或包校验未通过；检查本次 runs/submission-* 的 delivery、阶段日志与 FILES 索引，修复后重跑 npm run submit。不要跳过测试或手改成功标记。"],
  ["FIXTURE_", "公开夹具闭环未完成；先运行 npm run verify:cycle 核对规则发现、独立回放和可信配方验收，不要当作真实模型或客户游戏成绩。"],
  ["BATCH_", "批量测试已阻断或受限；检查逐目标授权、有效期、计划哈希及精确资源清单。导入链接不代表授权，不要放开登录/API/私密数据访问。"],
  ["MODEL_HTTP_", "模型服务返回非 2xx；检查服务日志与 base URL，用 preflight 复核。"],
  ["PREFLIGHT_HTTP_", "预检请求失败；检查服务是否在跑、端口与鉴权。"],
  // 浏览器实测（pilot）报错由专门流程产出，统一给一条兜底提示，不臆造每条的具体语义。
  ["PILOT_", "浏览器实测未通过；按 pilot 报告里的阻断项逐条处理（构建身份/RNG/授权/浏览器就绪），不要用替身结论代替实测。"],
  ["ONBOARDING_", "参见 docs/WEB-ONBOARDING.md；先用 doctor 检查授权范围、构建哈希、浏览器和桥的复位状态。"],
];

export function hintFor(code: string): string | null {
  const exact = errorHelp[code];
  if (exact) return exact;
  for (const [prefix, hint] of prefixHelp) {
    if (code.startsWith(prefix)) return hint;
  }
  return null;
}

const safeCode = /^[A-Z][A-Z0-9_: .-]{0,160}$/;

/**
 * 把异常格式化成终端可读的两三行。非安全消息（可能夹带服务返回）一律不外显。
 * `verbose` 为真时追加堆栈。
 */
export function formatError(error: unknown, verbose: boolean): string[] {
  const lines: string[] = [];
  // 先按错误类型分流：JSON 解析失败与文件缺失是最常见的两类输入错误，
  // 它们没有「安全错误码」，但也不该退化成笼统的 COMMAND_FAILED。
  if (error instanceof SyntaxError) {
    lines.push("错误：INVALID_JSON_INPUT");
    lines.push(`下一步：${hintFor("INVALID_JSON_INPUT")}`);
  } else if (typeof (error as { code?: unknown })?.code === "string"
    && (error as { code: string }).code === "ENOENT") {
    lines.push("错误：INPUT_NOT_FOUND");
    lines.push(`下一步：${hintFor("INPUT_NOT_FOUND")}`);
  } else {
    const message = error instanceof Error ? error.message : "";
    const code = safeCode.test(message) ? message : "COMMAND_FAILED";
    lines.push(`错误：${code}`);
    const hint = hintFor(code);
    if (hint) lines.push(`下一步：${hint}`);
  }
  if (verbose && error instanceof Error && error.stack) lines.push("", error.stack);
  return lines;
}
