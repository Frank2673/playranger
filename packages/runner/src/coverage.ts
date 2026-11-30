import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { sha256 } from "./artifact.ts";

/**
 * 覆盖率账本（2026-11-10）。
 *
 * 铁律：**分母必须由人写**。工具只负责把轨迹里真实发生过的格子/动作/对象求并集，
 * 再除以人写下的范围。缺范围就报 UNVERIFIED，绝不用「轨迹里出现过多少」反过来
 * 当分母 —— 那样任何一次只走一格的运行都能报 100%，比不报更有害。
 *
 * 第二条：范围与轨迹不符（走到声明里没有的格子/动作/对象）时报 SCOPE_MISMATCH，
 * 而不是把新格悄悄加进分母。分母变了就是验收标准变了，必须由人重写范围。
 */

const CellSchema = z.object({
  x: z.number().int().min(0).max(255),
  y: z.number().int().min(0).max(255),
}).strict();

const NameSchema = z.string().regex(/^[A-Za-z0-9_.:+*\-]{1,64}$/);
const ActionNameSchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);

export const CoverageSpaceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("grid"),
    width: z.number().int().min(1).max(256),
    height: z.number().int().min(1).max(256),
    /**
     * 人写的不可达格（墙、装饰、界外）。分母 = 宽×高 − 不可达数。
     * 宁可多算不可达（低估覆盖率），也不能少算（高估覆盖率）。
     */
    unreachable: z.array(CellSchema).max(4096).default([]),
  }).strict(),
  z.object({
    kind: z.literal("named_targets"),
    /** UI 通道的「格子」：场景里真实存在的命名目标。 */
    targets: z.array(NameSchema).min(1).max(200),
  }).strict(),
]);

export const CoverageScopeSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  /** 分母从哪来、由谁核对过。少于 12 字视为没写。 */
  provenance: z.string().min(12).max(600),
  space: CoverageSpaceSchema,
  actionTypes: z.array(ActionNameSchema).min(1).max(64),
  /** 空数组 = 明确「本作没有可交互对象」；缺省 = 未声明，该通道不出数。 */
  interactables: z.array(NameSchema).max(200).optional(),
  /** 人写的验收底线（0..1）。工具不设默认值：没写就是不设线。 */
  floors: z.object({
    space: z.number().min(0).max(1).optional(),
    actionTypes: z.number().min(0).max(1).optional(),
    interactables: z.number().min(0).max(1).optional(),
  }).strict().optional(),
}).strict();

export type CoverageScope = z.infer<typeof CoverageScopeSchema>;

export const COVERAGE_STATUSES = [
  "covered", "below-floor", "unverified", "scope-mismatch", "no-traces",
] as const;
export type CoverageStatus = typeof COVERAGE_STATUSES[number];

export interface ChannelMeasure {
  declared: number;
  visited: number;
  /** 0..100；declared 为 0 时是 null（百分比无定义，不能写成 0）。 */
  percent: number | null;
  missing: string[];
  missingCount: number;
}

export interface GridSpaceMeasure extends ChannelMeasure {
  kind: "grid";
  cells: { x: number; y: number; visits: number }[];
  cellsTruncated: boolean;
  /** 只被「走到出口的轨迹」踩过的格子数：证明该格在可通关路径上。 */
  completedCells: number;
}

export interface NamedSpaceMeasure extends ChannelMeasure {
  kind: "named_targets";
}

export interface CoverageReport {
  version: "0.1";
  tool: "PlayRaanger";
  targetId: string;
  status: CoverageStatus;
  scopeSha256: string;
  provenance: string;
  traces: {
    consumed: number;
    byKind: { case: number; repro: number };
    scenarios: string[];
    completedRuns: number;
    steps: number;
    /** 明细只留前 50 条；计数另给，避免一整个 runs/ 把报告撑成日志。 */
    skipped: { path: string; reason: string }[];
    skippedCount: number;
    skippedByReason: Record<string, number>;
    /** 目录里没有 result.json / repro.json：不是轨迹，不算跳过。 */
    ignoredDirs: number;
  };
  space: GridSpaceMeasure | NamedSpaceMeasure;
  actionTypes: ChannelMeasure;
  interactables: ChannelMeasure | null;
  /** 只报计数、不报百分比：状态空间的分母没人能写出来。 */
  variety: { distinctStateHashes: number; distinctCaseStates: number };
  unverified: { channel: string; reason: string }[];
  mismatches: { kind: string; detail: string; source: string }[];
  floors: CoverageScope["floors"] | null;
  floorBreaches: string[];
  elapsedMs: number;
  modelCalled: false;
  sourceModified: false;
}

/** 单条轨迹抽出来的事实。任何一步读不懂就整条跳过：半条轨迹会让覆盖率高估。 */
interface TraceFacts {
  path: string;
  kind: "case" | "repro";
  scenarios: string[];
  completed: boolean;
  cells: { x: number; y: number }[];
  actions: { type: string; target: string | null }[];
  stateHashes: string[];
  caseStates: string[];
  steps: number;
}

const CaseStateSchema = z.object({
  scenario: z.string().min(1).optional(),
  player: z.object({ x: z.number().int(), y: z.number().int() }).optional(),
  coins: z.number().optional(),
  hasKey: z.boolean().optional(),
  terminated: z.boolean().optional(),
  chests: z.array(z.object({ opened: z.boolean() })).optional(),
});

const CaseTraceSchema = z.object({
  status: z.string().min(1),
  initial: z.object({ state: CaseStateSchema }).nullish(),
  steps: z.array(z.object({
    action: z.object({ command: z.string().min(1), targetId: z.string().nullish() }),
    before: CaseStateSchema.nullish(),
    after: CaseStateSchema.nullish(),
    transition: z.object({ accepted: z.boolean().optional() }).nullish(),
  })).default([]),
});

const ReproTraceSchema = z.object({
  target: z.object({ game: z.string().min(1) }).nullish(),
  steps: z.array(z.object({
    action: z.object({
      channel: z.string().min(1),
      action: z.object({
        command: z.string().nullish(),
        targetId: z.string().nullish(),
        type: z.string().nullish(),
        target: z.string().nullish(),
      }),
    }),
    stateHash: z.string().nullish(),
  })).default([]),
});

const fail = (code: string): never => {
  throw new Error(code);
};

function percentOf(visited: number, declared: number): number | null {
  if (declared === 0) return null;
  return Math.round((visited / declared) * 1000) / 10;
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) dup.add(value);
    seen.add(value);
  }
  return [...dup];
}

/** 范围自检：重复格会静默缩小分母，越界格会凭空造出格子，两者都必须当场拒绝。 */
function validateScope(scope: CoverageScope): void {
  if (scope.space.kind === "grid") {
    const keys = scope.space.unreachable.map(cell => `${cell.x},${cell.y}`);
    if (duplicates(keys).length > 0) fail("COVERAGE_SCOPE_INVALID");
    for (const cell of scope.space.unreachable) {
      if (cell.x >= scope.space.width || cell.y >= scope.space.height) fail("COVERAGE_SCOPE_INVALID");
    }
    const walkable = scope.space.width * scope.space.height - scope.space.unreachable.length;
    // 全图都不可达等于分母为 0；这种范围写错了，不该当成「没有可覆盖的东西」放过去。
    if (walkable <= 0) fail("COVERAGE_SCOPE_INVALID");
  } else if (duplicates(scope.space.targets).length > 0) {
    fail("COVERAGE_SCOPE_INVALID");
  }
  if (duplicates(scope.actionTypes).length > 0) fail("COVERAGE_SCOPE_INVALID");
  if (scope.interactables && duplicates(scope.interactables).length > 0) fail("COVERAGE_SCOPE_INVALID");
}

function caseFingerprint(state: z.infer<typeof CaseStateSchema>): string | null {
  if (!state.player) return null;
  const opened = state.chests?.map(chest => (chest.opened ? "1" : "0")).join("") ?? "?";
  return `${state.player.x},${state.player.y}|${state.coins ?? "?"}|${opened}|${state.hasKey ? 1 : 0}`;
}

function readCaseTrace(path: string, raw: unknown): TraceFacts | { error: string } {
  const parsed = CaseTraceSchema.safeParse(raw);
  if (!parsed.success) return { error: "UNREADABLE_CASE" };
  const trace = parsed.data;
  const states = [trace.initial?.state ?? null];
  const cells: { x: number; y: number }[] = [];
  const actions: { type: string; target: string | null }[] = [];
  const caseStates: string[] = [];
  let completed = false;
  for (const step of trace.steps) {
    if (!step.action.command) return { error: "UNREADABLE_STEP" };
    actions.push({ type: step.action.command, target: step.action.targetId ?? null });
    states.push(step.before ?? null, step.after ?? null);
  }
  for (const state of states) {
    if (!state) continue;
    if (state.player) cells.push({ x: state.player.x, y: state.player.y });
    const fingerprint = caseFingerprint(state);
    if (fingerprint) caseStates.push(fingerprint);
    if (state.terminated === true) completed = true;
  }
  const scenarios = [...new Set(states.flatMap(state => (state?.scenario ? [state.scenario] : [])))];
  return {
    path, kind: "case", scenarios, completed, cells, actions,
    stateHashes: [], caseStates: [...new Set(caseStates)], steps: trace.steps.length,
  };
}

function readReproTrace(path: string, raw: unknown): TraceFacts | { error: string } {
  const parsed = ReproTraceSchema.safeParse(raw);
  if (!parsed.success) return { error: "UNREADABLE_REPRO" };
  const trace = parsed.data;
  const actions: { type: string; target: string | null }[] = [];
  const hashes: string[] = [];
  for (const step of trace.steps) {
    // repro 不存状态，只有动作与状态哈希。grid 通道给 command，ui 通道给 type。
    const type = step.action.channel === "ui" ? step.action.action.type : step.action.action.command;
    if (!type) return { error: "UNREADABLE_STEP" };
    const target = step.action.channel === "ui"
      ? step.action.action.target ?? null : step.action.action.targetId ?? null;
    actions.push({ type, target });
    if (step.stateHash) hashes.push(step.stateHash);
  }
  return {
    path, kind: "repro", scenarios: [], completed: false,
    cells: [], actions, stateHashes: [...new Set(hashes)], caseStates: [],
    steps: trace.steps.length,
  };
}

/** 一条轨迹属于哪个游戏：先看同目录 manifest，再看 repro.target.game。都没有就跳过。 */
async function gameIdOf(path: string, raw: unknown): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(join(dirname(path), "manifest.json"), "utf8")) as {
      buildInfo?: { gameId?: unknown };
    };
    if (typeof manifest.buildInfo?.gameId === "string") return manifest.buildInfo.gameId;
  } catch {
    // 没有 manifest 就走下一条路，不当作错误。
  }
  const target = (raw as { target?: { game?: unknown } } | null)?.target;
  return typeof target?.game === "string" ? target.game : null;
}

export interface CoverageInput { path: string; data: unknown; gameId: string | null }

const MAX_TRACES = 500;
const MAX_CELL_LIST = 2000;
const MAX_SKIPPED_DETAIL = 50;

/**
 * 把一批轨迹并起来算覆盖。纯函数：gameId 由收集阶段读好，单测不必碰磁盘。
 */
export function computeCoverage(
  rawScope: unknown, inputs: CoverageInput[],
  options: { skipped?: { path: string; reason: string }[]; ignoredDirs?: number } = {},
): CoverageReport {
  const started = performance.now();
  const scope = CoverageScopeSchema.parse(rawScope);
  validateScope(scope);
  const skipped = [...(options.skipped ?? [])];
  const consumed: TraceFacts[] = [];
  for (const input of inputs) {
    if (consumed.length >= MAX_TRACES) {
      skipped.push({ path: input.path, reason: "TRACE_LIMIT" });
      continue;
    }
    const gameId = input.gameId;
    // 混着传一整个 runs/ 是常态：别的游戏的轨迹不是「范围写错了」，是压根不该算。
    if (gameId === null) { skipped.push({ path: input.path, reason: "UNKNOWN_TARGET" }); continue; }
    if (gameId !== scope.targetId) { skipped.push({ path: input.path, reason: "FOREIGN_TARGET" }); continue; }
    const isCase = typeof (input.data as { status?: unknown } | null)?.status === "string";
    const facts = isCase ? readCaseTrace(input.path, input.data) : readReproTrace(input.path, input.data);
    if ("error" in facts) { skipped.push({ path: input.path, reason: facts.error }); continue; }
    consumed.push(facts);
  }

  const mismatches: { kind: string; detail: string; source: string }[] = [];
  const unverified: { channel: string; reason: string }[] = [];

  // —— 空间通道 ——
  const cellVisits = new Map<string, number>();
  const completedCells = new Set<string>();
  const targetHits = new Map<string, number>();
  let sawCellField = false;
  let sawTargetField = false;
  for (const trace of consumed) {
    for (const cell of trace.cells) {
      sawCellField = true;
      const key = `${cell.x},${cell.y}`;
      cellVisits.set(key, (cellVisits.get(key) ?? 0) + 1);
      if (trace.completed) completedCells.add(key);
    }
    for (const action of trace.actions) {
      if (action.target !== null && trace.kind === "repro") {
        sawTargetField = true;
        targetHits.set(action.target, (targetHits.get(action.target) ?? 0) + 1);
      }
    }
  }

  let space: GridSpaceMeasure | NamedSpaceMeasure;
  if (scope.space.kind === "grid") {
    const blocked = new Set(scope.space.unreachable.map(cell => `${cell.x},${cell.y}`));
    const declaredCells: { x: number; y: number }[] = [];
    for (let y = 0; y < scope.space.height; y++) {
      for (let x = 0; x < scope.space.width; x++) {
        if (!blocked.has(`${x},${y}`)) declaredCells.push({ x, y });
      }
    }
    const declaredKeys = new Set(declaredCells.map(cell => `${cell.x},${cell.y}`));
    for (const key of cellVisits.keys()) {
      const [x, y] = key.split(",").map(Number) as [number, number];
      if (!declaredKeys.has(key)) {
        mismatches.push({
          kind: blocked.has(key) ? "OCCUPIED_UNREACHABLE" : "CELL_OUT_OF_SCOPE",
          detail: `轨迹里出现了声明范围外的格子 (${x},${y})`,
          source: consumed.find(trace => trace.cells.some(c => `${c.x},${c.y}` === key))?.path ?? "",
        });
      }
    }
    const visitedCells = declaredCells.filter(cell => cellVisits.has(`${cell.x},${cell.y}`));
    const all: GridSpaceMeasure = {
      kind: "grid",
      declared: declaredCells.length,
      visited: sawCellField ? visitedCells.length : 0,
      percent: percentOf(visitedCells.length, declaredCells.length),
      missing: [],
      missingCount: 0,
      cells: visitedCells
        .map(cell => ({ ...cell, visits: cellVisits.get(`${cell.x},${cell.y}`) ?? 0 }))
        .sort((a, b) => b.visits - a.visits || a.y - b.y || a.x - b.x)
        .slice(0, MAX_CELL_LIST),
      cellsTruncated: visitedCells.length > MAX_CELL_LIST,
      completedCells: [...completedCells].filter(key => declaredKeys.has(key)).length,
    };
    all.missing = declaredCells.filter(cell => !cellVisits.has(`${cell.x},${cell.y}`))
      .map(cell => `${cell.x},${cell.y}`);
    all.missingCount = all.missing.length;
    all.missing = all.missing.slice(0, 50);
    if (!sawCellField) {
      // 只有 repro 轨迹（不存状态）时格子覆盖无从计算，报「查不了」而不是 0%。
      space = { ...all, visited: 0, percent: null, missing: [], missingCount: 0, cells: [], completedCells: 0 };
      unverified.push({ channel: "space", reason: "NO_STATE_FIELD" });
    } else {
      space = all;
    }
  } else {
    const declared = [...new Set(scope.space.targets)];
    for (const key of targetHits.keys()) {
      if (!declared.includes(key)) {
        mismatches.push({
          kind: "UNDECLARED_TARGET",
          detail: `轨迹里出现了未声明的目标 ${key}`,
          source: consumed.find(trace => trace.actions.some(a => a.target === key))?.path ?? "",
        });
      }
    }
    const visited = declared.filter(key => targetHits.has(key));
    space = {
      kind: "named_targets",
      declared: declared.length,
      visited: visited.length,
      percent: percentOf(visited.length, declared.length),
      missing: declared.filter(key => !targetHits.has(key)).slice(0, 50),
      missingCount: declared.length - visited.length,
    };
    if (!sawTargetField) {
      space = { ...space, visited: 0, percent: null, missing: [], missingCount: 0 };
      unverified.push({ channel: "space", reason: "NO_TARGET_FIELD" });
    }
  }

  // —— 动作类型通道 ——
  const actionHits = new Set<string>();
  for (const trace of consumed) for (const action of trace.actions) actionHits.add(action.type);
  for (const type of actionHits) {
    if (!scope.actionTypes.includes(type)) {
      const source = consumed.find(trace => trace.actions.some(a => a.type === type))?.path ?? "";
      mismatches.push({ kind: "UNDECLARED_ACTION", detail: `轨迹里出现了未声明的动作 ${type}`, source });
    }
  }
  const usedActions = scope.actionTypes.filter(type => actionHits.has(type));
  const actionTypes: ChannelMeasure = {
    declared: scope.actionTypes.length,
    visited: usedActions.length,
    percent: percentOf(usedActions.length, scope.actionTypes.length),
    missing: scope.actionTypes.filter(type => !actionHits.has(type)).slice(0, 50),
    missingCount: scope.actionTypes.length - usedActions.length,
  };
  if (consumed.length > 0 && actionHits.size === 0) {
    unverified.push({ channel: "actionTypes", reason: "NO_ACTION_FIELD" });
  }

  // —— 可交互对象通道 ——
  let interactables: ChannelMeasure | null = null;
  if (scope.interactables) {
    const hit = new Set<string>();
    for (const trace of consumed) {
      for (const action of trace.actions) {
        if (action.type === "interact" && action.target) hit.add(action.target);
      }
    }
    for (const key of hit) {
      if (!scope.interactables.includes(key)) {
        const source = consumed.find(trace => trace.actions.some(a => a.type === "interact" && a.target === key))?.path ?? "";
        mismatches.push({ kind: "UNDECLARED_INTERACTABLE", detail: `轨迹里出现了未声明的交互对象 ${key}`, source });
      }
    }
    const used = scope.interactables.filter(key => hit.has(key));
    interactables = {
      declared: scope.interactables.length,
      visited: used.length,
      percent: percentOf(used.length, scope.interactables.length),
      missing: scope.interactables.filter(key => !hit.has(key)).slice(0, 50),
      missingCount: scope.interactables.length - used.length,
    };
  }

  const floorBreaches: string[] = [];
  if (scope.floors) {
    const check = (channel: string, measure: ChannelMeasure | null, floor: number | undefined) => {
      if (floor === undefined || measure === null) return;
      if (measure.percent === null) return; // 0 项的分母没有百分比，也就无所谓底线
      if (measure.percent / 100 < floor - 1e-9) floorBreaches.push(channel);
    };
    check("space", space, scope.floors.space);
    check("actionTypes", actionTypes, scope.floors.actionTypes);
    check("interactables", interactables, scope.floors.interactables);
  }

  const status: CoverageStatus = consumed.length === 0 ? "no-traces"
    : mismatches.length > 0 ? "scope-mismatch"
      : unverified.length > 0 ? "unverified"
        : floorBreaches.length > 0 ? "below-floor" : "covered";

  return {
    version: "0.1",
    tool: "PlayRaanger",
    targetId: scope.targetId,
    status,
    scopeSha256: sha256(canonicalScope(scope)),
    provenance: scope.provenance,
    traces: {
      consumed: consumed.length,
      byKind: {
        case: consumed.filter(trace => trace.kind === "case").length,
        repro: consumed.filter(trace => trace.kind === "repro").length,
      },
      scenarios: [...new Set(consumed.flatMap(trace => trace.scenarios))].sort(),
      completedRuns: consumed.filter(trace => trace.completed).length,
      steps: consumed.reduce((sum, trace) => sum + trace.steps, 0),
      skipped: skipped.slice(0, MAX_SKIPPED_DETAIL),
      skippedCount: skipped.length,
      skippedByReason: skipped.reduce<Record<string, number>>((tally, item) => {
        tally[item.reason] = (tally[item.reason] ?? 0) + 1;
        return tally;
      }, {}),
      ignoredDirs: options.ignoredDirs ?? 0,
    },
    space,
    actionTypes,
    interactables,
    variety: {
      distinctStateHashes: new Set(consumed.flatMap(trace => trace.stateHashes)).size,
      distinctCaseStates: new Set(consumed.flatMap(trace => trace.caseStates)).size,
    },
    unverified,
    mismatches,
    floors: scope.floors ?? null,
    floorBreaches,
    elapsedMs: Math.round(performance.now() - started),
    modelCalled: false,
    sourceModified: false,
  };
}

/** 与磁盘无关的稳定摘要（scope 已经过 Schema，键序固定）。 */
function canonicalScope(scope: CoverageScope): string {
  return JSON.stringify(scope);
}

export interface CoverageTraceFile extends CoverageInput {}

/** 读一个轨迹文件，并把「它属于哪个游戏」定下来（manifest 优先，其次 repro.target.game）。 */
async function readTraceFile(path: string): Promise<CoverageTraceFile> {
  const data = JSON.parse(await readFile(path, "utf8")) as unknown;
  return { path, data, gameId: await gameIdOf(path, data) };
}

/** 从一个文件或目录收集轨迹。目录只扫一层：runs/<run>/result.json 与 runs/<run>/repro.json。 */
export async function collectCoverageInputs(
  input: string,
): Promise<{ inputs: CoverageTraceFile[]; skipped: { path: string; reason: string }[]; ignoredDirs: number }> {
  const info = await stat(input);
  const inputs: CoverageTraceFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let ignoredDirs = 0;
  if (info.isFile()) {
    if (!/(result|repro)\.json$/.test(input)) fail("COVERAGE_INPUT_NOT_TRACE");
    inputs.push(await readTraceFile(input));
    return { inputs, skipped, ignoredDirs };
  }
  const entries = await readdir(input, { withFileTypes: true });
  const names = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  if (names.has("result.json") || names.has("repro.json")) {
    // 目录本身就是一条 run：result.json 更全，同目录两个都在时只认它。
    const name = names.has("result.json") ? "result.json" : "repro.json";
    if (names.has("result.json") && names.has("repro.json")) {
      skipped.push({ path: join(input, "repro.json"), reason: "DUPLICATE_VIEW" });
    }
    inputs.push(await readTraceFile(join(input, name)));
    return { inputs, skipped, ignoredDirs };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(input, entry.name);
    let inner: string[];
    try { inner = await readdir(dir); } catch { skipped.push({ path: dir, reason: "UNREADABLE_DIR" }); continue; }
    const pick = inner.includes("result.json") ? "result.json" : inner.includes("repro.json") ? "repro.json" : null;
    // 没有 result.json / repro.json 的目录不是「被跳过的轨迹」，是压根不是轨迹。
    if (!pick) { ignoredDirs++; continue; }
    if (pick === "result.json" && inner.includes("repro.json")) {
      skipped.push({ path: join(dir, "repro.json"), reason: "DUPLICATE_VIEW" });
    }
    try {
      inputs.push(await readTraceFile(join(dir, pick)));
    } catch {
      skipped.push({ path: join(dir, pick), reason: "INVALID_JSON" });
    }
  }
  return { inputs, skipped, ignoredDirs };
}

export async function runCoverage(
  runsRoot: string, rawScope: unknown, inputs: CoverageTraceFile[],
  options: { skipped?: { path: string; reason: string }[]; ignoredDirs?: number } = {},
): Promise<{ directory: string; report: CoverageReport }> {
  const scope = CoverageScopeSchema.parse(rawScope);
  const report = computeCoverage(scope, inputs, options);
  const directory = join(runsRoot, `coverage-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "scope.json"), JSON.stringify(scope, null, 2), { flag: "wx" });
  const body = JSON.stringify(report, null, 2);
  await writeFile(join(directory, "report.json"), body, { flag: "wx" });
  await writeFile(join(directory, "report.sha256"), `${sha256(body)}\n`, { flag: "wx" });
  await writeFile(join(directory, "report.md"), coverageMarkdown(report), { flag: "wx" });
  return { directory, report };
}

function percentText(measure: ChannelMeasure): string {
  if (measure.percent === null) return `N/A（声明 ${measure.declared} 项，分母为 0）`;
  return `${measure.visited}/${measure.declared}（${measure.percent.toFixed(1)}%）`;
}

/** 一句话结论：先报数，再报这一数能不能用。 */
export function coverageSummaryLine(report: CoverageReport): string {
  // 一条轨迹都没读到时连百分比都不给：0/59 容易被读成「试过了，没覆盖」。
  if (report.status === "no-traces") {
    const counts = [`空间 0/${report.space.declared}`, `动作 0/${report.actionTypes.declared}`];
    if (report.interactables) counts.push(`交互对象 0/${report.interactables.declared}`);
    return `覆盖率 ${report.targetId}：没有可用轨迹 —— ${counts.join("、")} 均不给百分比`;
  }
  const parts = [
    `空间 ${percentText(report.space)}`,
    `动作 ${percentText(report.actionTypes)}`,
  ];
  if (report.interactables) parts.push(`交互对象 ${percentText(report.interactables)}`);
  const label: Record<CoverageStatus, string> = {
    covered: "可用",
    "below-floor": `低于声明底线（${report.floorBreaches.join(" / ")}）`,
    unverified: `查不了：${report.unverified.map(item => `${item.channel}=${item.reason}`).join("，")}`,
    "scope-mismatch": `范围与轨迹不符（${report.mismatches.length} 处），数字不可信`,
    "no-traces": "没有可用轨迹，不报百分比",
  };
  return `覆盖率 ${report.targetId}：${parts.join("；")} —— ${label[report.status]}`;
}

export function coverageMarkdown(report: CoverageReport): string {
  const lines = [
    `# 覆盖率账本 ${report.targetId}`,
    "",
    `- 结论：**${report.status}**`,
    `- ${coverageSummaryLine(report)}`,
    `- 分母来源：${report.provenance}`,
    `- 范围摘要：${report.scopeSha256}`,
    `- 轨迹：${report.traces.consumed} 条（case ${report.traces.byKind.case} / repro ${report.traces.byKind.repro}），`
      + `步数 ${report.traces.steps}，走到出口 ${report.traces.completedRuns} 条`,
    `- 场景：${report.traces.scenarios.length ? report.traces.scenarios.join("、") : "（未知）"}`,
    `- 状态多样性：repro 状态哈希 ${report.variety.distinctStateHashes} 个；case 状态指纹 ${report.variety.distinctCaseStates} 个`,
    "",
    `## 空间`,
    "",
    `- ${percentText(report.space)}`,
  ];
  if (report.space.kind === "grid") {
    lines.push(`- 走到出口的轨迹覆盖 ${report.space.completedCells} 格`);
    lines.push(`- 访问次数前 20：${report.space.cells.slice(0, 20)
      .map(cell => `(${cell.x},${cell.y})×${cell.visits}`).join("、") || "无"}`);
    if (report.space.missingCount > 0) {
      lines.push(`- 从未访问 ${report.space.missingCount} 格：${report.space.missing.slice(0, 20).map(key => `(${key})`).join("、")}`);
    }
  } else if (report.space.missingCount > 0) {
    lines.push(`- 从未触达 ${report.space.missingCount} 个：${report.space.missing.join("、")}`);
  }
  lines.push("", "## 动作类型", "", `- ${percentText(report.actionTypes)}`);
  if (report.actionTypes.missingCount > 0) lines.push(`- 从未使用：${report.actionTypes.missing.join("、")}`);
  if (report.interactables) {
    lines.push("", "## 可交互对象", "", `- ${percentText(report.interactables)}`);
    if (report.interactables.missingCount > 0) lines.push(`- 从未交互：${report.interactables.missing.join("、")}`);
  }
  if (report.unverified.length > 0) {
    lines.push("", "## 查不了", "");
    for (const item of report.unverified) lines.push(`- ${item.channel}：${item.reason}（不报 0%，也不报通过）`);
  }
  if (report.mismatches.length > 0) {
    lines.push("", "## 范围与轨迹不符", "");
    for (const item of report.mismatches.slice(0, 20)) {
      lines.push(`- ${item.kind}：${item.detail}${item.source ? `（${item.source}）` : ""}`);
    }
    lines.push("", "分母必须由人重写：工具不会把新出现的东西偷偷加进分母。");
  }
  if (report.traces.skippedCount > 0) {
    lines.push("", "## 跳过的输入", "",
      `共 ${report.traces.skippedCount} 条：`
      + Object.entries(report.traces.skippedByReason).map(([reason, count]) => `${reason} ${count}`).join(" / "));
    for (const item of report.traces.skipped.slice(0, 20)) lines.push(`- ${item.reason}：${item.path}`);
  }
  lines.push("", "模型调用：0；未修改游戏源码。", "");
  return lines.join("\n");
}
