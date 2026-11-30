import { createHash } from "node:crypto";
import * as z from "zod";
import { ActionSchema, canonical } from "../../protocol/src/index.ts";

/**
 * 复现契约（T2.1 / D1，2026-11-11）。
 *
 * 目标：把「一次失败」变成「一份可重放、可最小化、可固化为回归用例的记录」。
 * 三条纪律：
 * 1) 只存重放所需的最小事实（动作、时序、种子、每步状态指纹），不存原始 console 文本；
 * 2) 记录里不得出现本机绝对路径（含盘符与 `..`），避免证据包外泄目录结构；
 * 3) webgl 目标只允许回环地址，避免测试误打到线上环境。
 */
/**
 * 协议版本（D4，2026-11-10）：0.2 起采样口径改为 `sampleObservation`
 * （离散投影 + grounded 连续稳定 K 次）。采样函数变了，`stateHash` 的语义就变了。
 */
export const REPRO_PROTOCOL_VERSION = "0.2" as const;

/** 历史版本：解析器永久可读，但重放前必须拒绝与新口径混比（CONTRACT §7 / §9.1）。 */
export const REPRO_LEGACY_VERSIONS = ["0.1"] as const;

/** 解析器接受的全部版本；未知版本一律 REPRO_INVALID，不做降级猜测。 */
export const REPRO_READABLE_VERSIONS = [REPRO_PROTOCOL_VERSION, ...REPRO_LEGACY_VERSIONS] as const;

/**
 * 复现要重现的结局。
 * 前四个与证据包 `EpisodeResult.status` 同名（缺陷类）；`PASSED` 是复现专用：
 * 一条"正确路径应当仍然通过"的记录同样是回归用例，不能只在缺陷时才固化。
 */
export const REPRO_OUTCOMES = [
  "DEFECT_CONFIRMED", "GAME_TERMINATED", "BUDGET_TRUNCATED", "ENVIRONMENT_FAILURE", "PASSED",
] as const;
export const ReproOutcomeSchema = z.enum(REPRO_OUTCOMES);

/** id 由内容摘要派生，保证同一份复现不会分裂出两个 id。 */
export const ReproIdSchema = z.string().regex(/^repro-[a-f0-9]{8,64}$/);
export const StateHashSchema = z.string().regex(/^[a-f0-9]{16,64}$/);

/** 网格通道：直接复用协议层动作，避免出现第二套动作语义。 */
export const GridReproActionSchema = z.object({
  channel: z.literal("grid"),
  action: ActionSchema,
}).strict();

/** UI/浏览器通道：L6 桥使用的 `{ type, target?, ticks?, actionId }` 形状。 */
export const UiReproActionSchema = z.object({
  channel: z.literal("ui"),
  action: z.object({
    type: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    // 真实目标名含 `*` / `+`（L6 诱饵：Token_S1_decoy_*、Token_S3_decoy_+）；
    // 仍禁止空白、斜杠与引号，避免把路径或行内脚本混进记录。
    target: z.string().regex(/^[A-Za-z0-9_.:+*\-]{1,64}$/).optional(),
    ticks: z.number().int().min(1).max(3600).optional(),
    actionId: z.string().regex(/^[A-Za-z0-9_.:+*\-]{1,64}$/),
  }).strict(),
}).strict();

export const ReproActionSchema = z.discriminatedUnion("channel", [
  GridReproActionSchema, UiReproActionSchema,
]);

export const ReproStepSchema = z.object({
  index: z.number().int().min(0).max(9999),
  action: ReproActionSchema,
  waitMs: z.number().int().min(0).max(60000),
  stateHash: StateHashSchema.nullable(),
  /** 该步的玩家位置（米）；只用于上报偏移，不参与分叉判定。旧记录可缺省。 */
  position: z.object({
    x: z.number(), y: z.number(), z: z.number(),
  }).strict().nullable().optional(),
  note: z.string().max(200).nullable(),
}).strict();

export const ReproTimingSchema = z.object({
  timestepMs: z.number().int().min(1).max(1000),
  maxSteps: z.number().int().min(1).max(10000),
  settleMs: z.number().int().min(0).max(60000),
  /** 首个动作之前的固定等待（关卡加载、规则卡驻留）。缺省视为 0，仅供 0.1 旧记录兼容。 */
  prepareMs: z.number().int().min(0).max(120000).optional(),
}).strict();

export const ReproTargetSchema = z.object({
  game: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  platform: z.enum(["webgl", "desktop", "headless"]),
  url: z.string().min(8).max(200).nullable(),
  buildHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  viewport: z.object({
    width: z.number().int().min(320).max(7680),
    height: z.number().int().min(240).max(4320),
    dpr: z.number().min(0.5).max(4),
  }).strict().nullable(),
}).strict();

export const ReproSourceSchema = z.object({
  kind: z.enum(["manual", "artifact", "log", "promote"]),
  ref: z.string().min(1).max(200).nullable(),
}).strict();

/** 去掉 id 的草稿：id 由内容派生，因此不属于身份。 */
const reproFields = {
  // 只接受「当前 + 可读历史」版本；未知版本 REPRO_INVALID，不做尽力而为的降级猜测。
  protocolVersion: z.enum(REPRO_READABLE_VERSIONS),
  createdAt: z.string().min(10).max(40),
  source: ReproSourceSchema,
  target: ReproTargetSchema,
  timing: ReproTimingSchema,
  seed: z.union([
    z.number().int().min(0).max(2147483647),
    z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
  ]),
  steps: z.array(ReproStepSchema).min(1).max(1000),
  expected: z.object({
    outcome: ReproOutcomeSchema,
    ruleIds: z.array(z.string().min(1).max(120)).max(20),
  }).strict(),
  notes: z.string().max(2000).nullable(),
};

interface StepShape {
  steps: readonly { index: number }[];
  timing: { maxSteps: number };
}

/** index 必须从 0 连续；步数不得超过 maxSteps（否则记录本身就是错的）。 */
function refineSteps(value: StepShape, ctx: z.RefinementCtx): void {
  value.steps.forEach((step, position) => {
    if (step.index !== position) {
      ctx.addIssue({
        code: "custom", path: ["steps", position, "index"],
        message: `第 ${position} 个动作的 index 应为 ${position}，实际 ${step.index}`,
      });
    }
  });
  if (value.steps.length > value.timing.maxSteps) {
    ctx.addIssue({
      code: "custom", path: ["timing", "maxSteps"],
      message: `maxSteps=${value.timing.maxSteps} 小于实际步数 ${value.steps.length}`,
    });
  }
}

export const ReproDraftSchema = z.object(reproFields).strict().superRefine(refineSteps);
export const ReproSchema = z.object({ id: ReproIdSchema, ...reproFields }).strict().superRefine(refineSteps);

export type Repro = z.infer<typeof ReproSchema>;
export type ReproDraft = z.infer<typeof ReproDraftSchema>;
export type ReproStep = z.infer<typeof ReproStepSchema>;
export type ReproAction = z.infer<typeof ReproActionSchema>;

const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;
const DRIVE_LETTER_ANYWHERE = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/;
const PARENT_ESCAPE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/**
 * 安全策略（与形状校验分开）：
 * - 相对路径：`source.ref` 不得是绝对路径、不得含 `..`；
 * - 脱敏：`notes` 不得出现盘符路径；
 * - 目标：webgl 必须有回环 http(s) URL，其它平台必须没有 URL。
 */
export function assertReproSafety(repro: Repro | ReproDraft): void {
  const ref = repro.source.ref;
  if (ref !== null && (ABSOLUTE_PATH.test(ref) || PARENT_ESCAPE.test(ref))) {
    throw new Error("REPRO_LEAK_PATH source.ref 必须是项目内相对路径，且不能含 ..");
  }
  if (repro.notes !== null && (ABSOLUTE_PATH.test(repro.notes) || DRIVE_LETTER_ANYWHERE.test(repro.notes))) {
    throw new Error("REPRO_LEAK_PATH notes 含本机绝对路径，请先脱敏");
  }
  if (repro.target.platform === "webgl") {
    if (repro.target.url === null) throw new Error("REPRO_INVALID target.url 在 webgl 平台必填");
    let parsed: URL;
    try {
      parsed = new URL(repro.target.url);
    } catch {
      throw new Error("REPRO_INVALID target.url 不是合法 URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("REPRO_INVALID target.url 只允许 http(s)");
    }
    if (!isLoopback(parsed.hostname)) {
      throw new Error("REPRO_INVALID target.url 必须指向回环地址（127.0.0.1 / localhost）");
    }
    if (parsed.hash !== "") throw new Error("REPRO_INVALID target.url 不允许 hash");
    // R6：游戏目标允许「白名单参数」，其余一律拒绝——与巡检「禁 query」不同轴。
    const allowed = new Set(["level", "scenario"]);
    const seen = new Set<string>();
    for (const [key, value] of parsed.searchParams) {
      if (!allowed.has(key)) throw new Error(`REPRO_INVALID target.url 不允许参数 ${key}`);
      if (seen.has(key)) throw new Error(`REPRO_INVALID target.url 参数 ${key} 重复`);
      seen.add(key);
      if (key === "level" && !/^[1-9][0-9]?$/.test(value)) throw new Error("REPRO_INVALID level 只允许 1-99");
      if (key === "scenario" && !/^[a-z0-9-]{1,32}$/.test(value)) throw new Error("REPRO_INVALID scenario 参数非法");
    }
    return;
  }
  if (repro.target.url !== null) {
    throw new Error("REPRO_INVALID 非 webgl 平台不允许 target.url");
  }
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "<root>: unknown";
  const where = issue.path.length > 0 ? issue.path.join(".") : "<root>";
  return `${where}: ${issue.message}`;
}

export function parseReproDraft(value: unknown): ReproDraft {
  const parsed = ReproDraftSchema.safeParse(value);
  if (!parsed.success) throw new Error(`REPRO_INVALID ${firstIssue(parsed.error)}`);
  assertReproSafety(parsed.data);
  return parsed.data;
}

export function parseRepro(value: unknown): Repro {
  const parsed = ReproSchema.safeParse(value);
  if (!parsed.success) throw new Error(`REPRO_INVALID ${firstIssue(parsed.error)}`);
  assertReproSafety(parsed.data);
  return parsed.data;
}

/** 旧口径记录（0.1）：可读、可展示，但不得用 0.2 的采样函数去对账。 */
export function isLegacyRepro(repro: Repro | ReproDraft): boolean {
  return repro.protocolVersion !== REPRO_PROTOCOL_VERSION;
}

/**
 * 混比护栏（D4）：采样函数变了 `stateHash` 的语义就变了。
 * 用新采样口径去比旧记录的哈希，得到的"一致/分叉"都不可解释，正是幻觉源。
 * 旧记录不删除、不静默升级；需要重新录制才能参与新口径对账。
 */
export function assertSamplingCompatible(repro: Repro): void {
  if (isLegacyRepro(repro)) throw new Error("REPRO_LEGACY_SAMPLE_MISMATCH");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** 观测里的「瞬态字段」：与玩法无关，且每次运行都不同。 */
const VOLATILE_OBSERVATION_KEYS = new Set(["frame", "perf", "time", "timestamp", "elapsedMs"]);

/** 数值统一保留 1 位小数（0.1），吸收物理步进与到达容差带来的抖动。 */
function roundDeep(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 10) / 10 : value;
  if (Array.isArray(value)) return value.map(roundDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (VOLATILE_OBSERVATION_KEYS.has(key)) continue;
      out[key] = roundDeep(inner);
    }
    return out;
  }
  return value;
}

/**
 * 观测投影（录制与重放必须共用）。
 *
 * - 剔除瞬态字段（帧号、性能窗口）；
 * - 一般数值量化到 0.1；
 * - 玩家坐标量化到 1 米：到达容差与物理步进会带来分米级抖动，
 *   而"根本没移动"这类回归仍然会被抓到（0 → 数米）。
 */
export function projectObservation(value: unknown): unknown {
  const rounded = roundDeep(value) as Record<string, unknown> | null;
  if (!rounded || typeof rounded !== "object") return rounded;
  const player = rounded.player as Record<string, unknown> | null | undefined;
  if (player && typeof player === "object") {
    for (const key of ["x", "y", "z"]) {
      if (typeof player[key] === "number") player[key] = Math.round(player[key] as number);
    }
  }
  return rounded;
}

export function observationDigest(observation: unknown): string {
  return sha256Hex(canonical(projectObservation(observation))).slice(0, 32);
}

/**
 * 离散投影：只保留"玩法语义"字段，彻底剔除玩家与 token 的坐标。
 *
 * 坐标是连续量，冷启动/物理步进/到达容差都会让它抖；用它判分叉必然误报。
 * 位置改为单独上报偏移量（`playerPosition` + `positionDelta`），不参与分叉判定。
 */
export function discreteProjection(value: unknown): unknown {
  const rounded = roundDeep(value) as Record<string, unknown> | null;
  if (!rounded || typeof rounded !== "object") return rounded;
  const { player: _player, ...rest } = rounded;
  if (Array.isArray(rest.tokens)) {
    rest.tokens = rest.tokens.map(item => {
      if (!item || typeof item !== "object") return item;
      const token = item as Record<string, unknown>;
      const { x: _x, y: _y, z: _z, ...keep } = token;
      return keep;
    });
  }
  return rest;
}

export function discreteDigest(observation: unknown): string {
  return sha256Hex(canonical(discreteProjection(observation))).slice(0, 32);
}

export function playerPosition(observation: unknown): { x: number; y: number; z: number } | null {
  const player = (observation as { player?: { x?: unknown; y?: unknown; z?: unknown } } | null)?.player;
  if (!player || typeof player.x !== "number" || typeof player.y !== "number" || typeof player.z !== "number") {
    return null;
  }
  return { x: player.x, y: player.y, z: player.z };
}

/** 位置偏差（米）。任一侧缺失返回 null——不猜。 */
export function positionDelta(
  recorded: { x: number; y: number; z: number } | null,
  observed: { x: number; y: number; z: number } | null,
): number | null {
  if (!recorded || !observed) return null;
  return Math.round(Math.hypot(recorded.x - observed.x, recorded.y - observed.y, recorded.z - observed.z) * 100) / 100;
}

/**
 * 采样收敛参数（D4 / H-A）：**录制与重放必须共用同一组常量**。
 *
 * 只要有一侧的 K 或判据不同，"同一状态"就会落在不同的帧上，
 * 分叉点会随轮次漂移（实测 4/6、第 1→2→3 步）。
 */
export const SAMPLE_STABLE_COUNT = 3;
export const SAMPLE_GAP_MS = 100;
export const SAMPLE_MAX_READS = 24;

export interface SampleDiagnostic {
  /** 本轮收敛所需的连续一致次数（两侧共用同一值）。 */
  stableCount: number;
  /** 最后一次连续一致的离散投影次数。 */
  keyStableCount: number;
  /** 最后一次连续一致的 grounded 次数。 */
  groundedStableCount: number;
  /** 采样时刻的 grounded；被测侧未提供则为 null，绝不猜、绝不进哈希。 */
  grounded: boolean | null;
  /** grounded 是否在稳定窗口内保持不变。 */
  groundedStable: boolean;
  /** 是否真正收敛；false = 读满上限仍未稳定，属降级采样，证据强度不足。 */
  settled: boolean;
  reads: number;
}

export interface SampleResult<T> {
  value: T;
  diagnostic: SampleDiagnostic;
}

export interface SampleOptions {
  stableCount?: number;
  gapMs?: number;
  maxReads?: number;
}

/** 只从原始观测读 grounded；`discreteProjection` 剔除整块 player，故它不会进入哈希。 */
function readGrounded(value: unknown): boolean | null {
  const grounded = (value as { player?: { grounded?: unknown } | null } | null)?.player?.grounded;
  return typeof grounded === "boolean" ? grounded : null;
}

/**
 * 单一采样函数（D4）：等「离散投影连续稳定 K 次 **且** grounded 连续稳定 K 次」再取观测。
 *
 * 为什么不能用"等第一次变化"：`arrived` 只是动作结束，拾取/计数再隔几帧才提交，
 * 那个"第一次变化"恰恰是过渡态；玩家若还在跳跃/下落（grounded=false），
 * 该瞬态在录制与重放之间不可复现。收敛到静止态才是对账的正确采样点。
 *
 * grounded 只用于收敛判定与诊断，**绝不参与 `discreteDigest`**——它是物理瞬态，
 * 进哈希必然制造假分叉。收敛不足时返回 `settled=false`，由报告层如实标注降级采样。
 */
export async function sampleObservation<T>(
  read: () => Promise<T>,
  options: SampleOptions = {},
): Promise<SampleResult<T>> {
  const stableCount = options.stableCount ?? SAMPLE_STABLE_COUNT;
  const gapMs = options.gapMs ?? SAMPLE_GAP_MS;
  const maxReads = options.maxReads ?? SAMPLE_MAX_READS;

  let latest = await read();
  let key = canonical(discreteProjection(latest));
  let grounded = readGrounded(latest);
  let keyStableCount = 1;
  let groundedStableCount = 1;
  let reads = 1;
  while (reads < maxReads) {
    if (keyStableCount >= stableCount && groundedStableCount >= stableCount) break;
    await new Promise(resolve => setTimeout(resolve, gapMs));
    const next = await read();
    reads += 1;
    const nextKey = canonical(discreteProjection(next));
    const nextGrounded = readGrounded(next);
    keyStableCount = nextKey === key ? keyStableCount + 1 : 1;
    groundedStableCount = nextGrounded === grounded ? groundedStableCount + 1 : 1;
    key = nextKey;
    grounded = nextGrounded;
    latest = next;
  }
  const settled = keyStableCount >= stableCount && groundedStableCount >= stableCount;
  return {
    value: latest,
    diagnostic: {
      stableCount, keyStableCount, groundedStableCount,
      grounded, groundedStable: groundedStableCount >= stableCount,
      settled, reads,
    },
  };
}

/**
 * 身份 = 场景内容，不含两个"录制元数据"：
 * - `id` 本身由摘要派生，不能自我引用；
 * - `createdAt` 每次录制都不同，若算进身份则同一复现永远无法去重。
 */
export function reproIdentity(repro: Repro): Omit<Repro, "id" | "createdAt"> {
  const { id: _id, createdAt: _createdAt, ...rest } = repro;
  return rest;
}

export function reproDigest(repro: Repro): string {
  return sha256Hex(canonical(reproIdentity(repro)));
}

/** 草稿摘要：与 `reproDigest` 同口径（同样剔除录制时间）。 */
export function draftDigest(draft: ReproDraft): string {
  const { createdAt: _createdAt, ...rest } = draft;
  return sha256Hex(canonical(rest));
}

export function reproIdFor(digest: string): string {
  return `repro-${digest.slice(0, 12)}`;
}

/**
 * 截取前 N 步（差分化最小化的基本操作）。
 *
 * 前缀的状态历史与完整序列一致：第 k 步之后的状态只由前 k 个动作决定。
 * 因此「截断记录 + 重放」本身就是一次有效的回合验证，不需要另写驱动器。
 */
export function takeSteps(repro: Repro, count: number): Repro {
  const length = Math.max(1, Math.min(count, repro.steps.length));
  const draft = {
    // 保留输入版本：legacy 记录不能被「截断」静默升级成新采样口径。
    protocolVersion: repro.protocolVersion,
    createdAt: repro.createdAt,
    source: repro.source,
    target: repro.target,
    timing: { ...repro.timing, maxSteps: Math.max(repro.timing.maxSteps, length) },
    seed: repro.seed,
    steps: repro.steps.slice(0, length).map((step, index) => ({ ...step, index })),
    expected: repro.expected,
    notes: repro.notes,
  } as unknown as ReproDraft;
  return finalizeRepro(draft);
}

/** 草稿 → 完整记录：先由场景内容算摘要，再用摘要前缀当 id，最后整体校验。 */
export function finalizeRepro(draft: ReproDraft): Repro {
  const parsedDraft = parseReproDraft(draft);
  return parseRepro({ ...parsedDraft, id: reproIdFor(draftDigest(parsedDraft)) });
}

export interface UiRunStepInput {
  action: { type: string; target?: string; ticks?: number; actionId: string };
  waitMs: number;
  /** 该步结束后的完整观测；只有它的摘要会进记录。 */
  state: unknown;
  note?: string | null;
}

export interface UiRunInput {
  game: string;
  url: string;
  buildHash?: string | null;
  viewport?: { width: number; height: number; dpr: number } | null;
  timestepMs: number;
  settleMs: number;
  prepareMs?: number;
  seed: string | number;
  sourceRef?: string | null;
  steps: UiRunStepInput[];
  passed: boolean;
  ruleIds?: string[];
  createdAt?: string;
}

/**
 * 「浏览器里真跑一遍 → 复现草稿」的纯映射（D2）。
 *
 * 只保留每步动作与**状态摘要**：观测里的帧号、性能窗口、时间戳都不进记录，
 * 否则同一现象两次运行会得到两个不同的 repro id。
 */
export function draftFromUiRun(run: UiRunInput): ReproDraft {
  if (run.steps.length === 0) throw new Error("REPRO_INVALID steps 为空，无法记录复现");
  return parseReproDraft({
    protocolVersion: REPRO_PROTOCOL_VERSION,
    createdAt: run.createdAt ?? new Date().toISOString(),
    source: { kind: "artifact", ref: run.sourceRef ?? null },
    target: {
      game: run.game,
      platform: "webgl",
      url: run.url,
      buildHash: run.buildHash ?? null,
      viewport: run.viewport ?? null,
    },
    timing: {
      timestepMs: run.timestepMs,
      settleMs: run.settleMs,
      ...(run.prepareMs === undefined ? {} : { prepareMs: run.prepareMs }),
      maxSteps: Math.max(run.steps.length, 64),
    },
    seed: run.seed,
    steps: run.steps.map((step, index) => ({
      index,
      action: { channel: "ui", action: step.action },
      waitMs: Math.min(60000, Math.max(0, Math.round(step.waitMs))),
      // 分叉只看离散状态；位置另存，重放时只报偏移量。
      stateHash: discreteDigest(step.state),
      position: playerPosition(step.state),
      note: step.note ?? null,
    })),
    expected: {
      outcome: run.passed ? "PASSED" : "DEFECT_CONFIRMED",
      ruleIds: run.ruleIds ?? [],
    },
    notes: null,
  });
}
