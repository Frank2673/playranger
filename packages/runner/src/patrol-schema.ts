import * as z from "zod";

const selector = z.string().min(1).max(240);

/**
 * 计划版本：0.1 = 交互 + 断言 + 资源/异常计数；0.2 = 增加错误分类、运行期身份、
 * 帧时间道与 query 白名单。0.2 的新字段全部可选，因此旧计划仍然合法，
 * 且 `patrolPlanHash` 对未声明新字段的旧计划保持不变（旧基线仍可比较）。
 */
export const PatrolPlanSchema = z.object({
  version: z.enum(["0.1", "0.2"]),
  targetId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  targetKind: z.enum(["tool-self-test", "test-fixture", "external-game"]),
  buildLabel: z.string().min(1).max(100),
  url: z.string().url(),
  /**
   * 允许出现在 url 上的 query 键白名单。默认空 = 仍然禁止任何 query，
   * 保持「巡检是页面级检查」的语义；关卡类目标（如 `?level=6`）需要显式声明键名。
   * 凭据、hash 与非本机地址不受本字段影响，一律拒绝。
   * 注意：query 本身参与 `patrolPlanHash`（它选的是被测目标），url 的机器与端口不参与（那是构建）。
   */
  urlParams: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/)).max(8).optional(),
  viewport: z.object({
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(320).max(2160),
  }).strict(),
  readySelector: selector,
  timeoutMs: z.number().int().min(1000).max(60000),
  /**
   * 默认只保留错误的规范化指纹（可区分不同错误类，但不含原文）。
   * 显式开启后才保存脱敏摘要；开启即表示你授权把该页面自己的报错文本写进本地产物。
   */
  capture: z.object({
    consoleText: z.boolean().optional(),
    pageErrorText: z.boolean().optional(),
  }).strict().optional(),
  /** 帧时间采样。默认关闭；软件光栅化时只记录不判红。 */
  perf: z.object({
    sampleMs: z.number().int().min(500).max(20000),
    frameBudgetMs: z.number().int().min(1).max(200).optional(),
  }).strict().optional(),
  /**
   * 资源内容真值：声明必需的同源资源 pathname 与期望 Content-Type。
   * 可选字段——不声明时 `patrolPlanHash` 逐字节不变（0.1/0.2 旧基线仍可对照）；
   * 声明后检查范围变了，哈希随之改变是正确行为。
   */
  resources: z.object({
    required: z.array(z.object({
      /** 同源 URL 的 pathname，精确匹配（不含 query）。 */
      path: z.string().min(1).max(240),
      /** 期望 Content-Type；比较时剥离 "; charset=..." 等参数、大小写不敏感。 */
      mime: z.string().min(1).max(120),
    }).strict()).min(1).max(32),
  }).strict().optional(),
  actions: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("click"), selector }).strict(),
    z.object({ type: z.literal("key"), key: z.enum(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Space", "Escape", "e"]) }).strict(),
    z.object({ type: z.literal("wait"), ms: z.number().int().min(0).max(5000) }).strict(),
    z.object({ type: z.literal("assert-visible"), selector }).strict(),
    z.object({ type: z.literal("assert-not-visible"), selector }).strict(),
    z.object({ type: z.literal("assert-text"), selector, equals: z.string().max(500) }).strict(),
    z.object({ type: z.literal("assert-count"), selector, equals: z.number().int().min(0).max(10000) }).strict(),
  ])).min(1).max(30),
}).strict();
export type PatrolPlan = z.infer<typeof PatrolPlanSchema>;

export const PatrolFindingSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.enum([
    "PAGE_ERROR", "CONSOLE_ERROR", "RESOURCE_HTTP_ERROR", "REQUEST_FAILED",
    "ACTION_FAILED", "ASSERTION_FAILED", "HORIZONTAL_OVERFLOW",
    "POLICY_RESOURCE_BLOCKED", "CAPTURE_INCOMPLETE",
    // 0.2 新增：运行期身份、帧时间与截断都必须显式出现在报告里，不允许静默。
    "CANVAS_MISSING", "WEBGL_CONTEXT_LOST", "SOFTWARE_RENDERER",
    "PERF_BUDGET_EXCEEDED", "PERF_REGRESSION", "FINDINGS_TRUNCATED",
    // 资源内容真值：返回 200 但内容不对，旧的 status 判定看不见。
    "REQUIRED_RESOURCE_MISSING", "RESOURCE_TYPE_MISMATCH", "RESOURCE_EMPTY_BODY",
  ]),
  severity: z.enum(["high", "medium", "info"]),
  location: z.string().max(300),
  observed: z.string().max(1200),
  expected: z.string().max(1200),
  occurrences: z.number().int().positive(),
  /** 规范化后的错误类指纹（12 位十六进制）。同一类的不同实例合并计数，不同类不再互相吞掉。 */
  signature: z.string().regex(/^[a-f0-9]{12}$/).optional(),
  /** 仅在计划显式开启 capture 时出现；已脱敏、有界。 */
  excerpt: z.string().max(300).optional(),
  methods: z.array(z.object({
    title: z.string().max(120), change: z.string().max(800),
    scope: z.string().max(300), verify: z.string().max(800),
    rootCauseConfirmed: z.literal(false),
  }).strict()).min(1).max(3),
}).strict();
export type PatrolFinding = z.infer<typeof PatrolFindingSchema>;

/** 运行期身份：区分「没画出来」与「画出来了但是软件光栅化」。 */
export const PatrolRuntimeSchema = z.object({
  canvas: z.boolean(),
  webglAvailable: z.boolean(),
  webglContextLost: z.boolean(),
  gpu: z.object({
    vendor: z.string().max(200), renderer: z.string().max(200), software: z.boolean(),
  }).strict(),
}).strict();
export type PatrolRuntime = z.infer<typeof PatrolRuntimeSchema>;

export const PatrolPerfSchema = z.object({
  totalFrames: z.number().int().nonnegative(),
  sampledFrames: z.number().int().nonnegative(),
  sampledMs: z.number().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
  stallThresholdMs: z.number().nonnegative(),
  stallCount: z.number().int().nonnegative(),
  longTaskCount: z.number().int().nonnegative(),
  longTaskTotalMs: z.number().nonnegative(),
  frameBudgetMs: z.number().int().nullable(),
  /** 只有硬件可解释时才允许为真；软件光栅化下恒为 false。 */
  overBudget: z.boolean(),
  hardwareRepresentative: z.boolean(),
}).strict();
export type PatrolPerf = z.infer<typeof PatrolPerfSchema>;

export const PatrolComparisonSchema = z.object({
  status: z.enum(["not-requested", "compared"]),
  baselineSha256: z.string().nullable(),
  introduced: z.array(z.string()), persistent: z.array(z.string()), notObservedThisRun: z.array(z.string()),
  /** 帧时间对照。未采样或两侧渲染器不可比时给出 reason，不用沉默代替结论。 */
  perf: z.object({
    status: z.enum(["not-sampled", "compared", "incomparable"]),
    baselineP95Ms: z.number().nullable(),
    currentP95Ms: z.number().nullable(),
    ratio: z.number().nullable(),
    reason: z.string().max(300).nullable(),
  }).strict().optional(),
}).strict();

export const PatrolResultSchema = z.object({
  version: z.enum(["0.1", "0.2"]),
  tool: z.literal("PlayRaanger"),
  targetId: z.string(), targetKind: PatrolPlanSchema.shape.targetKind,
  buildLabel: z.string(), planSha256: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.string(), elapsedMs: z.number().nonnegative(),
  status: z.enum(["checks-passed", "issues-found", "incomplete"]),
  actions: z.array(z.object({
    index: z.number().int().min(0), type: z.string(), location: z.string(),
    status: z.enum(["passed", "failed", "not-run"]),
    screenshot: z.string().nullable(),
  }).strict()).max(30),
  assertionsExecuted: z.number().int().nonnegative(),
  /** 不同错误类的数量；occurrences 之和才是原始事件数。两者分开，避免「9 次」被读成「9 个问题」。 */
  errorClasses: z.number().int().nonnegative().optional(),
  findings: z.array(PatrolFindingSchema).max(200),
  evidence: z.array(z.object({ file: z.string().regex(/^frame-\d{3}\.png$/), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(31),
  runtime: PatrolRuntimeSchema.optional(),
  perf: PatrolPerfSchema.optional(),
  comparison: PatrolComparisonSchema,
  coverage: z.object({
    browserInteraction: z.literal(true), runtimeErrors: z.literal(true), resourceResponses: z.literal(true),
    visualSemantics: z.literal(false), saveMigration: z.literal(false), nativePlatforms: z.literal(false),
    modifiesSource: z.literal(false), modelCalled: z.literal(false),
    /** 帧时间道是否真的跑了；未声明 perf 的计划恒为 false。 */
    frameTiming: z.boolean().optional(),
    /** 异常条目达到上限后有新条目被丢弃；不允许静默截断。 */
    findingsTruncated: z.boolean().optional(),
    /** 是否声明了资源内容真值层；旧 0.1/0.2 结果不带此字段仍合法。 */
    resourceContent: z.boolean().optional(),
  }).strict(),
  /** 资源内容真值汇总。只在计划声明 resources 时写入，旧结果不带此字段仍合法。 */
  resourceTruth: z.object({
    required: z.number().int().nonnegative(),
    /** 整轮出现同源响应的 required 条数；命中不等于内容正确。 */
    observed: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(),
    typeMismatch: z.number().int().nonnegative(),
    emptyBody: z.number().int().nonnegative(),
    /** response.body() 读取失败、无法确认字节长度的条数；不得假装通过。 */
    captureIncomplete: z.number().int().nonnegative(),
  }).strict().optional(),
  limitations: z.array(z.string()),
}).strict();
export type PatrolResult = z.infer<typeof PatrolResultSchema>;
