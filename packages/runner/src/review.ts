import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import * as z from "zod";
import { buildLedger, type DashboardLedger, type DefectChain } from "./dashboard.ts";
import { assertInside, runsRoot } from "./paths.ts";

/**
 * 人机审查台（Review Bench）。
 *
 * 与看板的分工：看板是**语料级总览**（L1 账本 → L2 页面），回答「整体怎么样」；
 * 审查台是**单缺陷证据级**，回答「你凭什么这么说，我能不能一眼验」。
 *
 * 三层沿用同一纪律：
 * - L0：`runs/<id>/` 执行器产物（只读，不改写）；
 * - L1：`review.json`，由 L0 + 看板账本算出，可随时重算；
 * - L2：`index.html`，只渲染 L1，视图层不产生新事实。
 *
 * 两条与看板不同的硬纪律：
 * 1. **置信度由证据算出，不抄结论**。工具自己写 `status: same` 不算「已验证」；
 *    要看步数跑完没有、采样退化几步、反证检查跑没跑。
 * 2. **verdict 与 confidence 是两个独立轴**。「确知没固化」（verdict=unknown,
 *    confidence=verified）和「不知道有没有固化」（confidence=unverified）不是一回事。
 */

export type Confidence = "verified" | "partial" | "unverified";
export type GateVerdict = "pass" | "fail" | "unknown";
export type GateId = "record" | "replay" | "minimize" | "repair" | "regression" | "promote";

export const GATE_IDS: readonly GateId[] = ["record", "replay", "minimize", "repair", "regression", "promote"];

export const REVIEW_RULES = [
  "每条主张都配反证：写明「什么会推翻它」，以及这项检查跑了没有。没跑就写 unchecked，不声称已排除。",
  "置信度由证据算出，不抄工具自己的结论字符串：步数没跑完、采样有退化、反证没跑，都只能给「部分验证」。",
  "verdict 与 confidence 是两个轴：「确知没做到」是 unknown + verified，「不知道」才是 unverified。",
  "每个证据格都带 runId + 文件 + 字段路径 + sha256，人能从页面回到字节；缺证据写「未提供」，不写 0。",
  "审查必须指认证据格才能提交：采纳/驳回/需补证都要选一个 basis，驳回必须写理由——防橡皮图章。",
  "连续量（位置偏移）只上报、不参与分叉判定：用抖动量判回归会制造假回归。",
] as const;

/** 一个证据格：人可以从像素回到字节的最小单位。 */
export interface EvidenceCell {
  runId: string;
  file: string;
  field: string;
  value: string | number | boolean | null;
  sha256: string | null;
}

/** 反证：什么会推翻主张，以及这项检查的状态。 */
export interface Falsifier {
  question: string;
  /** cleared = 跑了且没推翻；triggered = 跑了且推翻了；unchecked = 没跑，不能声称已排除。 */
  state: "cleared" | "triggered" | "unchecked";
  detail: string;
  cell: EvidenceCell | null;
}

export interface Gate {
  id: GateId;
  title: string;
  claim: string;
  verdict: GateVerdict;
  confidence: Confidence;
  /** 置信度为什么是这一档——由证据算出。 */
  confidenceReason: string;
  evidence: EvidenceCell[];
  falsifiers: Falsifier[];
  /** 人怎么自己复跑这一步；给不出就写 null，不编命令。 */
  rerun: string | null;
  missing: string[];
}

/** 回放对齐尺：录制哈希 vs 重放哈希，逐步对齐；位置偏移单独一道，不参与判定。 */
export interface RulerStep {
  index: number;
  recorded: string | null;
  observed: string | null;
  match: "same" | "divergent" | "skipped" | "not-run";
  deltaMeters: number | null;
}
export interface ReplayRuler {
  runId: string;
  steps: RulerStep[];
  divergenceIndex: number | null;
  maxPositionDelta: number | null;
  degradedSteps: number | null;
}

/** 越界尺：工具有没有碰它不该碰的东西。null = 产物没记，不当作 false。 */
export interface BlastFence {
  runId: string;
  originalProjectWritten: boolean | null;
  artOrMapChanged: boolean | null;
  replacementFiles: number | null;
  protectedFilesUnchanged: boolean | null;
  provenance: string | null;
  patchFile: string | null;
  patchBytes: number | null;
  patchLines: number | null;
  patchTargets: string[];
}

export interface ReviewLedger {
  version: "1";
  tool: "PlayRaanger";
  generatedAt: string;
  rules: readonly string[];
  reproId: string;
  chain: DefectChain;
  /** 语料口径：审查台不自己扫 runs/，链来自看板账本，分母与看板一致。 */
  corpus: { runsDir: string; collected: number; unidentified: number; limit: number; ledgerGeneratedAt: string };
  gates: Gate[];
  ruler: ReplayRuler | null;
  fence: BlastFence | null;
  /** 审查记录（--record 回流后才有）；没有就是 null，不写空数组冒充「已审查」。 */
  record: ReviewRecord | null;
  recordSource: string | null;
  notes: string[];
}

export const ReviewDecisionSchema = z.object({
  gate: z.enum(["record", "replay", "minimize", "repair", "regression", "promote"]),
  decision: z.enum(["accept", "reject", "need-evidence"]),
  /** 必须指向该关卡真实存在的证据格，否则拒绝——防橡皮图章。 */
  basis: z.object({
    runId: z.string().min(1).max(200),
    file: z.string().min(1).max(200),
    field: z.string().min(1).max(200),
  }).strict(),
  note: z.string().max(2000),
  reviewer: z.string().min(1).max(120),
  at: z.string().min(10).max(40),
}).strict();

export const ReviewRecordSchema = z.object({
  version: z.literal("1"),
  tool: z.literal("PlayRaanger"),
  reproId: z.string().min(1).max(200),
  /** 绑定被审查的那份 review.json 的哈希：证据换了，旧审查自动失效。 */
  reviewSha256: z.string().regex(/^[a-f0-9]{64}$/),
  decisions: z.array(ReviewDecisionSchema).min(1).max(6),
}).strict();

export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;
export type ReviewRecord = z.infer<typeof ReviewRecordSchema>;

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const rec = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

interface Loaded { data: Record<string, unknown>; sha256: string }

/** 只读链上运行目录里的指定文件；读不到返回 null（缺失是事实，不是 0）。 */
async function loadJson(base: string, file: string): Promise<Loaded | null> {
  const path = join(base, file);
  assertInside(base, path);
  try {
    const text = await readFile(path, "utf8");
    const parsed: unknown = JSON.parse(text);
    const data = rec(parsed);
    if (data === null) return null;
    return { data, sha256: createHash("sha256").update(text).digest("hex") };
  } catch {
    return null;
  }
}

async function loadText(base: string, file: string): Promise<{ text: string; sha256: string } | null> {
  const path = join(base, file);
  assertInside(base, path);
  try {
    const text = await readFile(path, "utf8");
    return { text, sha256: createHash("sha256").update(text).digest("hex") };
  } catch {
    return null;
  }
}

const cell = (
  runId: string, file: string, field: string,
  value: string | number | boolean | null, sha256: string | null,
): EvidenceCell => ({ runId, file, field, value, sha256 });

/** 命令里的路径一律正斜杠：Windows 反斜杠粘进 shell 会被当转义吃掉。 */
const toPosix = (value: string): string => value.split("\\").join("/");

interface GatePaths {
  /** 运行目录相对仓库根，用来拼「拷进去就能跑」的命令。 */
  runRel: (runId: string) => string;
  /** 链上真实存在的 repro.json / minimized.json（相对仓库根）；找不到就是 null，不编路径。 */
  repro: string | null;
  minimized: string | null;
}

/**
 * repro replay / minimize / promote 收的是**文件路径**，不是 reproId。
 * 所以这里只报盘上真实存在、且 id 对得上的那一份；找不到就返回 null，
 * 让关卡写「未提供」，而不是给一条跑不起来的命令。
 */
async function resolveReproPath(
  root: string, base: string, chain: DefectChain, id: string,
): Promise<string | null> {
  const registryDir = join(root, ".playraanger-local", "repro-cases", id);
  assertInside(root, registryDir);
  const promoted = await loadJson(registryDir, "repro.json");
  if (promoted !== null && str(promoted.data.id) === id) {
    return toPosix(relative(root, join(registryDir, "repro.json")));
  }
  for (const run of chain.runs) {
    const dir = join(base, run.runId);
    for (const file of ["repro.json", "minimized.json"] as const) {
      const loaded = await loadJson(dir, file);
      if (loaded !== null && str(loaded.data.id) === id) {
        return toPosix(relative(root, join(dir, file)));
      }
    }
  }
  return null;
}

const CONFIDENCE_LABELS: Record<Confidence, string> = {
  verified: "已验证", partial: "部分验证", unverified: "未验证",
};
const VERDICT_LABELS: Record<GateVerdict, string> = {
  pass: "主张成立", fail: "被反证推翻", unknown: "判不出",
};
const FALSIFIER_LABELS: Record<Falsifier["state"], string> = {
  cleared: "已排除", triggered: "命中", unchecked: "没跑",
};

const GATE_TITLES: Record<GateId, string> = {
  record: "G1 录制：这串动作确实触发了缺陷",
  replay: "G2 重放：换一次运行还能复现",
  minimize: "G3 最小化：删到更短仍然复现",
  repair: "G4 修复：只改这一处，原路径没坏",
  regression: "G5 回归：改完之后原来好的还好",
  promote: "G6 固化：这条缺陷进了回归库",
};

/** G1：录制。case 走 result.json 的逐步断言，l6 走 artifact.json 的逐步观测。 */
async function gateRecord(base: string, chain: DefectChain, paths: GatePaths): Promise<Gate> {
  const run = chain.runs.find(item => item.kind === "case") ?? chain.runs.find(item => item.kind === "l6");
  const missing: string[] = [];
  const evidence: EvidenceCell[] = [];
  const falsifiers: Falsifier[] = [];
  if (run === undefined) {
    return {
      id: "record", title: GATE_TITLES.record,
      claim: "未提供：链上没有 case / l6 运行，无法判断缺陷是怎么录下来的。",
      verdict: "unknown", confidence: "unverified",
      confidenceReason: "链上没有任何录制运行（不是「录制失败」，是「没找到录制产物」）。",
      evidence, falsifiers, rerun: null, missing: ["链上没有 case / l6 运行"],
    };
  }
  const dir = join(base, run.runId);
  const isL6 = run.kind === "l6";
  const file = isL6 ? "artifact.json" : "result.json";
  const loaded = await loadJson(dir, file);
  if (loaded === null) {
    return {
      id: "record", title: GATE_TITLES.record,
      claim: "未提供：录制运行在链上，但读不到它的逐步证据文件。",
      verdict: "unknown", confidence: "unverified",
      confidenceReason: `${run.runId}/${file} 读不到或不是 JSON 对象；不拿目录存在当作证据存在。`,
      evidence, falsifiers, rerun: null, missing: [`${run.runId}/${file}`],
    };
  }
  const { data, sha256 } = loaded;

  if (isL6) {
    const observations = arr(data.observations);
    const actions = arr(data.actions);
    const success = bool(data.success);
    const trap = bool(data.trap);
    const perf = rec(data.perf);
    evidence.push(
      cell(run.runId, file, "success", success, sha256),
      cell(run.runId, file, "trap", trap, sha256),
      cell(run.runId, file, "observations.length", observations.length, sha256),
      cell(run.runId, file, "actions.length", actions.length, sha256),
      cell(run.runId, file, "perf.pass", perf === null ? null : bool(perf.pass), sha256),
    );
    falsifiers.push({
      question: "有没有逐步观测，还是只有一个总结论？",
      state: observations.length > 0 ? "cleared" : "triggered",
      detail: observations.length > 0
        ? `录到 ${observations.length} 步观测，人可以逐步核对。`
        : "observations 为空：只有结论没有过程，不能算已验证。",
      cell: cell(run.runId, file, "observations.length", observations.length, sha256),
    });
    falsifiers.push({
      question: "性能预算过了吗？（不过不等于缺陷，但会影响重放可比性）",
      state: perf === null ? "unchecked" : bool(perf.pass) === true ? "cleared" : "triggered",
      detail: perf === null ? "产物没有 perf 段（旧版 l6），这项没跑。" : `perf.pass=${String(bool(perf.pass))}。`,
      cell: perf === null ? null : cell(run.runId, file, "perf.pass", bool(perf.pass), sha256),
    });
    // 观测数与动作数对不上＝有动作没留下过程证据。这不是「通过」，是证据缺口。
    const observedIds = new Set(observations.map(item => str(rec(item)?.actionId)).filter((id): id is string => id !== null));
    const unobserved = actions
      .map(item => str(rec(item)?.actionId))
      .filter((id): id is string => id !== null && !observedIds.has(id));
    const covered = actions.length > 0 && unobserved.length === 0 && observations.length === actions.length;
    falsifiers.push({
      question: "每个动作都留下观测了吗？没观测到的动作等于没验。",
      state: actions.length === 0 ? "unchecked" : covered ? "cleared" : "triggered",
      detail: actions.length === 0
        ? "产物没写 actions，这项反证无法检查。"
        : covered
          ? `${actions.length} 个动作对应 ${observations.length} 步观测，逐步可核对。`
          : `actions ${actions.length} 个，observations 只有 ${observations.length} 步${unobserved.length > 0 ? `；没有观测的动作：${unobserved.join(", ")}` : ""}。结论只覆盖被观测到的那部分。`,
      cell: cell(run.runId, file, "observations.length", observations.length, sha256),
    });
    const url = str(data.url);
    const verified = success !== null && observations.length > 0 && covered;
    return {
      id: "record", title: GATE_TITLES.record,
      claim: success === true
        ? `L6 场景跑通（success=true）${trap === true ? "并命中陷阱" : ""}；artifact.json 录到 ${observations.length}/${actions.length} 个动作的观测。`
        : success === false ? "L6 场景没跑通：录制本身失败，后面的复现无从谈起。" : "未提供：产物没写 success。",
      verdict: success === true && observations.length > 0 ? "pass" : success === false ? "fail" : "unknown",
      confidence: verified ? "verified" : success !== null ? "partial" : "unverified",
      confidenceReason: verified
        ? "success 与逐步观测都在，且每个动作都有观测，可核对。"
        : success === null ? "连 success 都没写，判不出。"
          : observations.length === 0 ? "有结论但缺逐步观测，只能算部分验证。"
            : `有结论也有观测，但 ${actions.length - observations.length} 个动作没留下观测：证据不完整，只能算部分验证。`,
      evidence, falsifiers,
      rerun: url === null ? null : `npm run cli -- l6 --url ${url}`,
      missing: url === null ? ["artifact.json 没写 url，给不出可复跑的命令"] : [],
    };
  }

  const status = str(data.status);
  const steps = arr(data.steps);
  let assertions = 0;
  let failed = 0;
  let firstFailure: { ruleId: string; expected: number | null; actual: number | null; message: string; step: number } | null = null;
  for (let index = 0; index < steps.length; index += 1) {
    const step = rec(steps[index]);
    if (step === null) continue;
    for (const rawAssertion of arr(step.assertions)) {
      const assertion = rec(rawAssertion);
      if (assertion === null) continue;
      assertions += 1;
      if (bool(assertion.passed) === false) {
        failed += 1;
        if (firstFailure === null) {
          firstFailure = {
            ruleId: str(assertion.ruleId) ?? "未提供",
            expected: num(assertion.expected), actual: num(assertion.actual),
            message: str(assertion.message) ?? "", step: index + 1,
          };
        }
      }
    }
  }
  const initial = rec(data.initial);
  const rng = initial === null ? null : rec(initial.rng);
  evidence.push(
    cell(run.runId, file, "status", status, sha256),
    cell(run.runId, file, "steps.length", steps.length, sha256),
    cell(run.runId, file, "assertions.total", assertions, sha256),
    cell(run.runId, file, "assertions.failed", failed, sha256),
    cell(run.runId, file, "initial.rng", rng === null ? null : JSON.stringify(rng).slice(0, 120), sha256),
  );
  if (firstFailure !== null) {
    evidence.push(
      cell(run.runId, file, `steps[${firstFailure.step - 1}].assertions.ruleId`, firstFailure.ruleId, sha256),
      cell(run.runId, file, `steps[${firstFailure.step - 1}].assertions.expected`, firstFailure.expected, sha256),
      cell(run.runId, file, `steps[${firstFailure.step - 1}].assertions.actual`, firstFailure.actual, sha256),
    );
  }
  falsifiers.push({
    question: "报 DEFECT_CONFIRMED，却一条断言都没失败？",
    state: assertions === 0 ? "unchecked" : status === "DEFECT_CONFIRMED" && failed === 0 ? "triggered" : "cleared",
    detail: assertions === 0
      ? "没有任何断言记录，这项反证无法检查。"
      : status === "DEFECT_CONFIRMED" && failed === 0
        ? `status=DEFECT_CONFIRMED 但 ${assertions} 条断言全过：结论与证据矛盾。`
        : `${failed}/${assertions} 条断言失败，与 status=${status ?? "未提供"} 一致。`,
    cell: cell(run.runId, file, "assertions.failed", failed, sha256),
  });
  falsifiers.push({
    question: "有没有逐步断言，还是只有一个总结论？",
    state: assertions > 0 ? "cleared" : "triggered",
    detail: assertions > 0 ? `${steps.length} 步共 ${assertions} 条断言，可逐条核对。` : "断言为空：只有结论没有过程。",
    cell: cell(run.runId, file, "assertions.total", assertions, sha256),
  });
  falsifiers.push({
    question: "初始状态带随机源吗？（没有就不能声称「同种子可复现」）",
    state: rng === null ? "unchecked" : "cleared",
    detail: rng === null ? "产物没写 initial.rng；不虚构种子。" : `initial.rng 已记录：${JSON.stringify(rng).slice(0, 80)}。`,
    cell: cell(run.runId, file, "initial.rng", rng === null ? null : "已记录", sha256),
  });
  const verdict: GateVerdict = status === null ? "unknown"
    : status === "DEFECT_CONFIRMED" && failed > 0 ? "pass"
      : status === "DEFECT_CONFIRMED" && failed === 0 && assertions > 0 ? "fail"
        : status === "ENVIRONMENT_FAILURE" ? "fail" : "unknown";
  const confidence: Confidence = status !== null && assertions > 0 ? "verified"
    : status !== null ? "partial" : "unverified";
  return {
    id: "record", title: GATE_TITLES.record,
    claim: status === null ? "未提供：产物没写 status。"
      : status === "DEFECT_CONFIRMED"
        ? `录制判定 DEFECT_CONFIRMED：${steps.length} 步里 ${failed}/${assertions} 条断言失败${firstFailure === null ? "" : `，首个失败在第 ${firstFailure.step} 步（${firstFailure.ruleId}）`}。`
        : `录制判定 ${status}：这不是「确认缺陷」，别当成缺陷证据。`,
    verdict, confidence,
    confidenceReason: confidence === "verified"
      ? "status 与逐步断言都在，且反证已检查。"
      : confidence === "partial" ? "有 status 但断言为空，只能算部分验证。" : "连 status 都没写，判不出。",
    evidence, falsifiers,
    rerun: `npm run cli -- replay --case ${paths.runRel(run.runId)}`,
    missing,
  };
}

/** G2：重放。同时产出回放对齐尺。 */
async function gateReplay(base: string, chain: DefectChain, paths: GatePaths): Promise<{ gate: Gate; ruler: ReplayRuler | null }> {
  const runs = chain.runs.filter(item => item.kind === "repro-replay");
  const run = runs[runs.length - 1];
  if (run === undefined) {
    return {
      gate: {
        id: "replay", title: GATE_TITLES.replay,
        claim: "未提供：链上没有重放运行，「能不能复现」这件事没验过。",
        verdict: "unknown", confidence: "unverified",
        confidenceReason: "没有 repro-replay 运行；录制成功不等于可复现。",
        evidence: [], falsifiers: [], rerun: null, missing: ["链上没有 repro-replay 运行"],
      },
      ruler: null,
    };
  }
  const dir = join(base, run.runId);
  const loaded = await loadJson(dir, "verdict.json");
  if (loaded === null) {
    return {
      gate: {
        id: "replay", title: GATE_TITLES.replay,
        claim: "未提供：重放运行在链上，但读不到 verdict.json。",
        verdict: "unknown", confidence: "unverified",
        confidenceReason: `${run.runId}/verdict.json 读不到；不拿目录存在当作重放成功。`,
        evidence: [], falsifiers: [], rerun: null, missing: [`${run.runId}/verdict.json`],
      },
      ruler: null,
    };
  }
  const { data, sha256 } = loaded;
  const state = str(data.state);
  const executed = num(data.executed);
  const total = num(data.total);
  const matched = num(data.matched);
  const divergenceIndex = num(data.divergenceIndex);
  const sampling = rec(data.sampling);
  const degradedSteps = sampling === null ? null : num(sampling.degradedSteps);
  const maxPositionDelta = num(data.maxPositionDelta);
  const evidence: EvidenceCell[] = [
    cell(run.runId, "verdict.json", "state", state, sha256),
    cell(run.runId, "verdict.json", "executed", executed, sha256),
    cell(run.runId, "verdict.json", "total", total, sha256),
    cell(run.runId, "verdict.json", "matched", matched, sha256),
    cell(run.runId, "verdict.json", "divergenceIndex", divergenceIndex, sha256),
    cell(run.runId, "verdict.json", "sampling.degradedSteps", degradedSteps, sha256),
    cell(run.runId, "verdict.json", "maxPositionDelta", maxPositionDelta, sha256),
    cell(run.runId, "verdict.json", "detail", str(data.detail), sha256),
  ];
  const complete = executed !== null && total !== null && executed >= total;
  const falsifiers: Falsifier[] = [
    {
      question: "步数跑完了吗？没跑完的部分不能算通过。",
      state: executed === null || total === null ? "unchecked" : complete ? "cleared" : "triggered",
      detail: executed === null || total === null ? "产物没写 executed/total（旧版 verdict）。"
        : complete ? `${executed}/${total} 步全部执行。` : `只执行 ${executed}/${total} 步：缺覆盖不能当零回归。`,
      cell: cell(run.runId, "verdict.json", "executed", executed, sha256),
    },
    {
      question: "notObserved 被当成「已修复」了吗？",
      state: state === null ? "unchecked" : state === "notObserved" ? "triggered" : "cleared",
      detail: state === "notObserved"
        ? "state=notObserved：这次没重现，**不等于修复**。工具不下修复结论。"
        : `state=${state ?? "未提供"}，不是 notObserved。`,
      cell: cell(run.runId, "verdict.json", "state", state, sha256),
    },
    {
      question: "采样退化了几步？（退化的步哈希不可信）",
      state: degradedSteps === null ? "unchecked" : degradedSteps === 0 ? "cleared" : "triggered",
      detail: degradedSteps === null ? "产物没写 sampling.degradedSteps，这项没跑。"
        : degradedSteps === 0 ? "没有退化步，哈希可信。" : `${degradedSteps} 步采样未稳定：这些步的哈希只能算参考。`,
      cell: cell(run.runId, "verdict.json", "sampling.degradedSteps", degradedSteps, sha256),
    },
    {
      question: "位置偏移参与分叉判定了吗？",
      state: "cleared",
      detail: "按设计不参与：连续量会抖动，用它会制造假回归。位置只上报偏移，见对齐尺第二道。",
      cell: cell(run.runId, "verdict.json", "maxPositionDelta", maxPositionDelta, sha256),
    },
  ];
  const verdict: GateVerdict = state === null ? "unknown"
    : state === "same" || state === "persistent" || state === "introduced" ? "pass"
      : state === "insufficient" ? "fail" : "unknown";
  const confidence: Confidence = state === null ? "unverified"
    : !complete || (degradedSteps !== null && degradedSteps > 0) ? "partial"
      : degradedSteps === null ? "partial" : "verified";
  const gate: Gate = {
    id: "replay", title: GATE_TITLES.replay,
    claim: state === null ? "未提供：产物没写 state。"
      : `重放判定 ${state}：执行 ${executed ?? "未提供"}/${total ?? "未提供"} 步，一致 ${matched ?? "未提供"} 步${divergenceIndex === null ? "，无分叉" : `，首个分叉在第 ${divergenceIndex + 1} 步`}。`,
    verdict, confidence,
    confidenceReason: confidence === "verified"
      ? "步数跑完、采样无退化、四条反证都检查过。"
      : confidence === "partial"
        ? !complete ? "步数没跑完：未执行部分不能算通过。"
          : degradedSteps !== null && degradedSteps > 0 ? `有 ${degradedSteps} 步采样退化，哈希可信度打折。`
            : "产物没写 sampling.degradedSteps，无法确认采样是否稳定。"
        : "连 state 都没写，判不出。",
    evidence, falsifiers,
    rerun: paths.repro === null ? null : `npm run cli -- repro replay ${paths.repro}`,
    missing: paths.repro === null ? ["盘上找不到这条链的 repro.json，给不出可复跑的命令"] : [],
  };

  const expectedHashes = arr(data.expectedHashes).map(item => str(item));
  const observedHashes = arr(data.hashes).map(item => str(item));
  const positions = arr(data.positionReport).map(item => rec(item));
  const length = Math.max(expectedHashes.length, observedHashes.length, positions.length);
  const steps: RulerStep[] = [];
  for (let index = 0; index < length; index += 1) {
    const recorded = expectedHashes[index] ?? null;
    const observed = observedHashes[index] ?? null;
    const position = positions[index] ?? null;
    const match: RulerStep["match"] = index >= (executed ?? 0) ? "not-run"
      : recorded === null ? "skipped"
        : observed === recorded ? "same" : "divergent";
    steps.push({
      index: index + 1, recorded, observed, match,
      deltaMeters: position === null ? null : num(position.deltaMeters),
    });
  }
  return {
    gate,
    ruler: {
      runId: run.runId, steps, divergenceIndex,
      maxPositionDelta, degradedSteps,
    },
  };
}

/** G3：最小化。达成不等于玩法正确，这条边界要写在页面上。 */
async function gateMinimize(base: string, chain: DefectChain, paths: GatePaths): Promise<Gate> {
  const runs = chain.runs.filter(item => item.kind === "repro-minimize");
  const run = runs[runs.length - 1];
  if (run === undefined) {
    return {
      id: "minimize", title: GATE_TITLES.minimize,
      claim: "未提供：链上没有最小化运行。",
      verdict: "unknown", confidence: "unverified",
      confidenceReason: "没有 repro-minimize 运行；不声称已最小化。",
      evidence: [], falsifiers: [], rerun: null, missing: ["链上没有 repro-minimize 运行"],
    };
  }
  const dir = join(base, run.runId);
  const loaded = await loadJson(dir, "result.json");
  if (loaded === null) {
    return {
      id: "minimize", title: GATE_TITLES.minimize,
      claim: "未提供：读不到 result.json。",
      verdict: "unknown", confidence: "unverified",
      confidenceReason: `${run.runId}/result.json 读不到。`,
      evidence: [], falsifiers: [], rerun: null, missing: [`${run.runId}/result.json`],
    };
  }
  const { data, sha256 } = loaded;
  const originalLength = num(data.originalLength);
  const minimizedLength = num(data.minimizedLength) ?? num(data.minimalLength);
  const verifiedSame = bool(data.verifiedSame);
  const verificationState = str(data.verificationState);
  const removedSteps = arr(data.removedSteps);
  const evaluations = num(data.evaluations);
  const evidence: EvidenceCell[] = [
    cell(run.runId, "result.json", "originalLength", originalLength, sha256),
    cell(run.runId, "result.json", "minimizedLength", minimizedLength, sha256),
    cell(run.runId, "result.json", "removedSteps.length", removedSteps.length, sha256),
    cell(run.runId, "result.json", "verifiedSame", verifiedSame, sha256),
    cell(run.runId, "result.json", "verificationState", verificationState, sha256),
    cell(run.runId, "result.json", "evaluations", evaluations, sha256),
    cell(run.runId, "result.json", "reason", str(data.reason), sha256),
  ];
  const falsifiers: Falsifier[] = [
    {
      question: "最小化之后重录重放验过吗？没验过的短序列不可信。",
      state: verifiedSame === null ? "unchecked" : verifiedSame ? "cleared" : "triggered",
      detail: verifiedSame === null ? "产物没写 verifiedSame（旧版或 prefix 模式），这项没跑。"
        : verifiedSame ? "verifiedSame=true：短序列能原样重放。"
          : `verifiedSame=false（verificationState=${verificationState ?? "未提供"}）：这份最小记录不可信，需人工核查。`,
      cell: cell(run.runId, "result.json", "verifiedSame", verifiedSame, sha256),
    },
    {
      question: "「更短仍能复现」被当成「玩法正确」了吗？",
      state: "cleared",
      detail: "按设计不当成：达成只表示更短的序列仍能复现同一终态，不表示玩法正确。",
      cell: null,
    },
  ];
  const verdict: GateVerdict = verifiedSame === true ? "pass" : verifiedSame === false ? "fail" : "unknown";
  const confidence: Confidence = verifiedSame === null ? "unverified"
    : verificationState === null ? "partial" : "verified";
  return {
    id: "minimize", title: GATE_TITLES.minimize,
    claim: originalLength === null || minimizedLength === null
      ? "未提供：产物没写步数。"
      : `从 ${originalLength} 步删到 ${minimizedLength} 步（删掉 ${removedSteps.length} 步，评估 ${evaluations ?? "未提供"} 次）${verifiedSame === true ? "，重放验证 same" : verifiedSame === false ? "，但重放验证未通过" : "，重放验证状态未提供"}。`,
    verdict, confidence,
    confidenceReason: confidence === "verified" ? "verifiedSame 与 verificationState 都在。"
      : confidence === "partial" ? "有 verifiedSame 但缺 verificationState，判不出是哪种失败。"
        : "产物没写 verifiedSame：不声称最小化成功。",
    evidence, falsifiers,
    rerun: paths.repro === null ? null : `npm run cli -- repro minimize ${paths.repro}`,
    missing: paths.repro === null ? ["盘上找不到这条链的 repro.json，给不出可复跑的命令"] : [],
  };
}

/** G4：修复。同时产出越界尺——直接回答「我不想做就不要硬改硬加」。 */
async function gateRepair(
  base: string, chain: DefectChain, paths: GatePaths, corpusRepairCount: number,
): Promise<{ gate: Gate; fence: BlastFence | null }> {
  const runs = chain.runs.filter(item => item.kind === "repair");
  const run = runs[runs.length - 1];
  const sourceCase = chain.runs.find(item => item.kind === "case");
  if (run === undefined) {
    // 语料里有 repair 但归不到这条链＝身份缺口，不是「没修过」。两者必须分开说。
    const unattributed = corpusRepairCount > 0;
    return {
      gate: {
        id: "repair", title: GATE_TITLES.repair,
        claim: unattributed
          ? `未提供：这条链上没有 repair 运行；但语料里有 ${corpusRepairCount} 个 repair 运行，它们的产物没写 reproId，归不到任何链——不猜。`
          : "未提供：链上没有修复运行。",
        verdict: "unknown", confidence: "unverified",
        confidenceReason: unattributed
          ? "repair 产物缺缺陷身份（reproId），无法确认哪次修复对应这条链；这是身份缺口，不是「没修过」。"
          : "没有 repair 运行；不声称已修复。",
        evidence: [],
        falsifiers: unattributed ? [{
          question: "修复运行真的不存在，还是只是归不到这条链？",
          state: "unchecked",
          detail: `语料里 ${corpusRepairCount} 个 repair 运行的 verification.json / case.json 都不带 reproId；这项反证查不了，不声称已排除。`,
          cell: null,
        }] : [],
        rerun: null,
        missing: unattributed
          ? ["链上没有 repair 运行", `语料里 ${corpusRepairCount} 个 repair 运行缺 reproId，归不到这条链（身份缺口，待执行器补写）`]
          : ["链上没有 repair 运行"],
      },
      fence: null,
    };
  }
  const dir = join(base, run.runId);
  const loaded = await loadJson(dir, "verification.json");
  const patch = await loadText(dir, "patch.diff");
  if (loaded === null) {
    return {
      gate: {
        id: "repair", title: GATE_TITLES.repair,
        claim: "未提供：读不到 verification.json。",
        verdict: "unknown", confidence: "unverified",
        confidenceReason: `${run.runId}/verification.json 读不到。`,
        evidence: [], falsifiers: [], rerun: null, missing: [`${run.runId}/verification.json`],
      },
      fence: null,
    };
  }
  const { data, sha256 } = loaded;
  const status = str(data.status);
  const provenance = str(data.provenance);
  const acceptancePassed = bool(data.acceptancePassed);
  const originalReproduced = bool(data.originalReproduced);
  const patchedReplayVerified = bool(data.patchedReplayVerified);
  const protectedFilesUnchanged = bool(data.protectedFilesUnchanged);
  const scope = rec(data.changeScope);
  const originalProjectWritten = scope === null ? null : bool(scope.originalProjectWritten);
  const artOrMapChanged = scope === null ? null : bool(scope.artOrMapChanged);
  const replacementFiles = scope === null ? null : num(scope.replacementFiles);
  const patchTargets = patch === null ? [] : patch.text
    .split("\n")
    .filter(line => line.startsWith("+++ ") || line.startsWith("--- "))
    .map(line => line.slice(4).trim())
    .filter(target => target !== "/dev/null");
  const evidence: EvidenceCell[] = [
    cell(run.runId, "verification.json", "status", status, sha256),
    cell(run.runId, "verification.json", "provenance", provenance, sha256),
    cell(run.runId, "verification.json", "acceptancePassed", acceptancePassed, sha256),
    cell(run.runId, "verification.json", "originalReproduced", originalReproduced, sha256),
    cell(run.runId, "verification.json", "patchedReplayVerified", patchedReplayVerified, sha256),
    cell(run.runId, "verification.json", "protectedFilesUnchanged", protectedFilesUnchanged, sha256),
    cell(run.runId, "verification.json", "changeScope.originalProjectWritten", originalProjectWritten, sha256),
    cell(run.runId, "verification.json", "changeScope.artOrMapChanged", artOrMapChanged, sha256),
    cell(run.runId, "verification.json", "changeScope.replacementFiles", replacementFiles, sha256),
    cell(run.runId, "patch.diff", "bytes", patch === null ? null : patch.text.length, patch?.sha256 ?? null),
    cell(run.runId, "patch.diff", "targets", patchTargets.length === 0 ? null : patchTargets.join(" | "), patch?.sha256 ?? null),
  ];
  const fence: BlastFence = {
    runId: run.runId, originalProjectWritten, artOrMapChanged, replacementFiles,
    protectedFilesUnchanged, provenance,
    patchFile: str(data.patchFile),
    patchBytes: patch === null ? null : patch.text.length,
    patchLines: patch === null ? null : patch.text.split("\n").length,
    patchTargets,
  };
  const falsifiers: Falsifier[] = [
    {
      question: "原缺陷真的复现了吗？没复现就是在修空气。",
      state: originalReproduced === null ? "unchecked" : originalReproduced ? "cleared" : "triggered",
      detail: originalReproduced === null ? "产物没写 originalReproduced（旧版 repair）。"
        : originalReproduced ? "原路径确实复现了缺陷，补丁有对象。" : "originalReproduced=false：补丁没有可修的对象。",
      cell: cell(run.runId, "verification.json", "originalReproduced", originalReproduced, sha256),
    },
    {
      question: "动了美术或地图吗？",
      state: artOrMapChanged === null ? "unchecked" : artOrMapChanged ? "triggered" : "cleared",
      detail: artOrMapChanged === null ? "产物没写 changeScope.artOrMapChanged，这项没跑。"
        : artOrMapChanged ? "artOrMapChanged=true：越界，工具改了不该改的东西。" : "artOrMapChanged=false：美术与地图未被触碰。",
      cell: cell(run.runId, "verification.json", "changeScope.artOrMapChanged", artOrMapChanged, sha256),
    },
    {
      question: "写了原项目吗？",
      state: originalProjectWritten === null ? "unchecked" : originalProjectWritten ? "triggered" : "cleared",
      detail: originalProjectWritten === null ? "产物没写 changeScope.originalProjectWritten。"
        : originalProjectWritten ? "originalProjectWritten=true：越界，补丁落到了原项目。" : "原项目未被写入，补丁只在隔离目录。",
      cell: cell(run.runId, "verification.json", "changeScope.originalProjectWritten", originalProjectWritten, sha256),
    },
    {
      question: "保护文件变了吗？",
      state: protectedFilesUnchanged === null ? "unchecked" : protectedFilesUnchanged ? "cleared" : "triggered",
      detail: protectedFilesUnchanged === null ? "产物没写 protectedFilesUnchanged。"
        : protectedFilesUnchanged ? "保护文件未变。" : "protectedFilesUnchanged=false：保护文件被改动。",
      cell: cell(run.runId, "verification.json", "protectedFilesUnchanged", protectedFilesUnchanged, sha256),
    },
    {
      question: "打完补丁后重放验了吗？",
      state: patchedReplayVerified === null ? "unchecked" : patchedReplayVerified ? "cleared" : "triggered",
      detail: patchedReplayVerified === null ? "产物没写 patchedReplayVerified。"
        : patchedReplayVerified ? "补丁后重放已验证。" : "patchedReplayVerified=false：补丁后没验过重放。",
      cell: cell(run.runId, "verification.json", "patchedReplayVerified", patchedReplayVerified, sha256),
    },
    {
      question: "这是 AI 自主修复吗？",
      state: provenance === null ? "unchecked" : "cleared",
      detail: provenance === null ? "产物没写 provenance。"
        : `provenance=${provenance}。按事实标注，不暗示 AI 自主能力。`,
      cell: cell(run.runId, "verification.json", "provenance", provenance, sha256),
    },
  ];
  const triggered = falsifiers.filter(item => item.state === "triggered").length;
  const unchecked = falsifiers.filter(item => item.state === "unchecked").length;
  const allKnown = [acceptancePassed, originalReproduced, patchedReplayVerified, protectedFilesUnchanged,
    originalProjectWritten, artOrMapChanged].every(value => value !== null);
  const verdict: GateVerdict = status === null ? "unknown"
    : triggered > 0 ? "fail"
      : status === "PATCH_VALIDATED_PENDING_REVIEW" && acceptancePassed === true ? "pass"
        : status === "VALIDATION_FAILED" ? "fail" : "unknown";
  const confidence: Confidence = !allKnown ? (status === null ? "unverified" : "partial")
    : unchecked > 0 ? "partial" : "verified";
  return {
    gate: {
      id: "repair", title: GATE_TITLES.repair,
      claim: status === null ? "未提供：产物没写 status。"
        : status === "PATCH_VALIDATED_PENDING_REVIEW"
          ? `补丁已验证，等待人工审查（PENDING_REVIEW，未自动合并）：替换 ${replacementFiles ?? "未提供"} 个文件，原项目未写入=${String(originalProjectWritten)}，美术/地图未改=${String(artOrMapChanged)}。`
          : `修复判定 ${status}。`,
      verdict, confidence,
      confidenceReason: confidence === "verified"
        ? "六个越界/验证字段齐全，六条反证都检查过。"
        : confidence === "partial"
          ? !allKnown ? "产物缺越界或验证字段（旧版 repair），不能声称已验证。" : `有 ${unchecked} 条反证没跑。`
          : "连 status 都没写，判不出。",
      evidence, falsifiers,
      // repair 收的是原始录制目录（readArtifact 要 result.json），不是 repair 自己的产物目录。
      rerun: sourceCase === undefined ? null : `npm run cli -- repair --case ${paths.runRel(sourceCase.runId)}`,
      missing: sourceCase === undefined ? ["链上没有原始 case 运行，给不出可复跑的修复命令"] : [],
    },
    fence,
  };
}

/** G5：回归。分母变了就不比——直接对着「一改全是新问题」。 */
function gateRegression(ledger: DashboardLedger, chain: DefectChain): Gate {
  const baseline = ledger.baseline;
  if (baseline === null) {
    return {
      id: "regression", title: GATE_TITLES.regression,
      claim: "未提供：没有基线账本，「改完之后原来好的还好吗」这件事没验过。",
      verdict: "unknown", confidence: "unverified",
      confidenceReason: "没传 --baseline；不给回归/修复结论。",
      evidence: [], falsifiers: [],
      rerun: "npm run cli -- dashboard --limit 500 --baseline <上一轮账本目录>",
      missing: ["没有基线账本"],
    };
  }
  const projectId = chain.projectId;
  const transitions = projectId === null ? [] : baseline.transitions.filter(item => item.projectId === projectId);
  const evidence: EvidenceCell[] = [
    cell("ledger", "ledger.json", "baseline.source", baseline.source, null),
    cell("ledger", "ledger.json", "baseline.regression", baseline.regression, null),
    cell("ledger", "ledger.json", "baseline.fixed", baseline.fixed, null),
    cell("ledger", "ledger.json", "baseline.incomparable", baseline.incomparable, null),
    cell("ledger", "ledger.json", "baseline.unverifiable", baseline.unverifiable, null),
  ];
  for (const item of transitions.slice(0, 12)) {
    evidence.push(cell("ledger", "ledger.json", `transitions[${item.surface}].transition`, item.transition, null));
  }
  const incomparable = transitions.filter(item => item.transition === "incomparable");
  const regression = transitions.filter(item => item.transition === "regression");
  const falsifiers: Falsifier[] = [
    {
      question: "分母变了吗？（契约/范围哈希换了，多出来的 fail 不是回归）",
      state: projectId === null ? "unchecked" : incomparable.length > 0 ? "triggered" : "cleared",
      detail: projectId === null ? "这条链认不出项目，无法定位它的检查面。"
        : incomparable.length > 0
          ? `${incomparable.length} 个检查面不可比：${incomparable.map(item => item.surface).join(", ")}。分母换了，不硬给结论。`
          : "本项目所有检查面口径一致，可比。",
      cell: cell("ledger", "ledger.json", "baseline.incomparable", baseline.incomparable, null),
    },
    {
      question: "「复现成功」被当成「健康」了吗？",
      state: "cleared",
      detail: "按设计排除：repro-replay / repro-minimize / matrix 的 pass 含义是复现成功，不进基线比较面。",
      cell: null,
    },
    {
      question: "两侧构建身份都读得到吗？",
      state: transitions.length === 0 ? "unchecked"
        : transitions.every(item => item.buildChanged !== null) ? "cleared" : "triggered",
      detail: transitions.length === 0 ? "没有可比的检查面。"
        : transitions.every(item => item.buildChanged !== null)
          ? "每个检查面都能判断构建是否变化。"
          : "有检查面两侧缺构建哈希：buildChanged=null（无法判断），不写成 false。",
      cell: null,
    },
  ];
  const verdict: GateVerdict = projectId === null || transitions.length === 0 ? "unknown"
    : regression.length > 0 ? "fail"
      : incomparable.length === transitions.length ? "unknown" : "pass";
  const confidence: Confidence = projectId === null || transitions.length === 0 ? "unverified"
    : incomparable.length > 0 ? "partial" : "verified";
  return {
    id: "regression", title: GATE_TITLES.regression,
    claim: projectId === null
      ? "未提供：这条链认不出项目，无法定位它的检查面。"
      : transitions.length === 0
        ? `未提供：基线里没有 ${projectId} 的可比检查面。`
        : `本项目 ${transitions.length} 个检查面：回归 ${regression.length} / 不可比 ${incomparable.length}。`,
    verdict, confidence,
    confidenceReason: confidence === "verified" ? "检查面口径一致，反证都检查过。"
      : confidence === "partial" ? "有检查面不可比：分母换了，结论只在可比子集上成立。"
        : "认不出项目或没有可比检查面。",
    evidence, falsifiers,
    rerun: `npm run cli -- dashboard --limit 500 --project ${projectId ?? "<project>"} --baseline <上一轮账本目录>`,
    missing: [],
  };
}

/** G6：固化。promoted=null 是「读不到」，不是「没固化」。 */
async function gatePromote(root: string, chain: DefectChain, paths: GatePaths): Promise<Gate> {
  const registryFile = ".playraanger-local/repro-registry.json";
  const registry = await loadJson(join(root, ".playraanger-local"), "repro-registry.json");
  const registrySha = registry === null ? null : registry.sha256;
  // 派生格：来自本次账本的计算结果，盘上没有对应文件，所以不假装它有哈希。
  const derived = (field: string, value: string | number | boolean | null): EvidenceCell =>
    cell("ledger", "(派生账本)", field, value, null);
  const registryCell = cell("registry", registryFile, `cases[${chain.reproId}]`, chain.promoted, registrySha);
  const evidence: EvidenceCell[] = [
    registryCell,
    derived("defects.reach", chain.reach),
    derived("defects.minimizedTo", chain.minimizedTo),
    derived("defects.origin", chain.origin),
  ];
  const falsifiers: Falsifier[] = [
    {
      question: "固化注册表读得到吗？读不到就不能说「没固化」。",
      state: chain.promoted === null ? "unchecked" : "cleared",
      detail: chain.promoted === null
        ? "注册表不可读：promoted=null（未知），不当作 false。"
        : `注册表可读，promoted=${String(chain.promoted)}。`,
      cell: registryCell,
    },
    {
      question: "「已固化」被当成「已修复」了吗？",
      state: "cleared",
      detail: "按设计不当成：reach 只描述证据链走到哪一步，不描述缺陷是否修好。",
      cell: derived("defects.reach", chain.reach),
    },
  ];
  const promoteTarget = paths.minimized ?? paths.repro;
  return {
    id: "promote", title: GATE_TITLES.promote,
    claim: chain.promoted === true
      ? `已固化进回归库（reach=${chain.reach}${chain.minimizedTo === null ? "" : `，最小化到 ${chain.minimizedTo}`}）。`
      : chain.promoted === false
        ? `确知未固化：注册表可读，这条链不在里面（reach=${chain.reach}）。这是状态，不是失败。`
        : "未提供：固化注册表读不到，不知道有没有固化。",
    verdict: chain.promoted === true ? "pass" : "unknown",
    confidence: chain.promoted === null ? "unverified" : "verified",
    confidenceReason: chain.promoted === null
      ? "注册表不可读：这是「不知道」，不是「没固化」。"
      : "注册表可读，答案确定——无论答案是 true 还是 false。",
    evidence, falsifiers,
    rerun: chain.promoted === true || promoteTarget === null
      ? null
      : `npm run cli -- repro promote ${promoteTarget}`,
    missing: chain.promoted === null
      ? ["固化注册表不可读"]
      : chain.promoted === false && promoteTarget === null
        ? ["盘上找不到可固化的 repro.json，给不出可复跑的命令"]
        : [],
  };
}

export interface ReviewOptions {
  chain: string;
  limit?: number;
  out?: string;
  project?: string;
  build?: string;
  baseline?: DashboardLedger | null;
  baselineSource?: string;
  record?: string;
}

/** L1：由 L0 + 看板账本算出审查账本。不扫 runs/ 全集，链来自账本，分母与看板一致。 */
export async function buildReview(
  root: string, runsDir: string | undefined, options: ReviewOptions,
): Promise<ReviewLedger> {
  const chainId = options.chain.trim();
  if (chainId === "") throw new Error("REVIEW_CHAIN_REQUIRED");
  const ledger = await buildLedger(root, runsDir, {
    limit: options.limit ?? 500,
    project: options.project,
    build: options.build,
    baseline: options.baseline ?? null,
    baselineSource: options.baselineSource,
  });
  const chain = ledger.defects.find(item => item.reproId === chainId);
  if (chain === undefined) throw new Error("REVIEW_CHAIN_NOT_FOUND");
  const base = runsRoot(root, runsDir);
  const paths: GatePaths = {
    runRel: runId => toPosix(relative(root, join(base, runId))),
    repro: await resolveReproPath(root, base, chain, chain.reproId),
    minimized: chain.minimizedTo === null
      ? null
      : await resolveReproPath(root, base, chain, chain.minimizedTo),
  };
  const record = await gateRecord(base, chain, paths);
  const replay = await gateReplay(base, chain, paths);
  const minimize = await gateMinimize(base, chain, paths);
  const repair = await gateRepair(base, chain, paths, ledger.runs.filter(item => item.kind === "repair").length);
  const regression = gateRegression(ledger, chain);
  const promote = await gatePromote(root, chain, paths);
  const gates = [record, replay.gate, minimize, repair.gate, regression, promote];
  const notes: string[] = [];
  if (chain.origin === "registry") notes.push("这条链只在固化注册表里，runs/ 已被清理：没有 L0 证据可核对，所有关卡只能写未提供。");
  if (chain.projectId === null) notes.push("这条链认不出项目：G5 回归无法定位检查面，不拿目录名顶替。");
  const unverified = gates.filter(gate => gate.confidence === "unverified").length;
  if (unverified > 0) notes.push(`${unverified} 个关卡未验证：证据缺失是事实，不是「通过」。`);
  const triggered = gates.flatMap(gate => gate.falsifiers).filter(item => item.state === "triggered").length;
  if (triggered > 0) notes.push(`${triggered} 条反证命中：主张与自己的证据对不上（结论被推翻，或证据有缺口），必须人工裁决，不自动装绿。`);
  const noRerun = gates.filter(gate => gate.rerun === null && gate.confidence !== "unverified").length;
  if (noRerun > 0) notes.push(`${noRerun} 个关卡给不出可复跑命令：盘上找不到对应输入文件，不编一条跑不起来的命令。`);
  return {
    version: "1", tool: "PlayRaanger", generatedAt: new Date().toISOString(),
    rules: REVIEW_RULES,
    reproId: chain.reproId, chain,
    corpus: {
      runsDir: ledger.corpus.runsDir, collected: ledger.corpus.collected,
      unidentified: ledger.corpus.unidentified, limit: ledger.corpus.limit,
      ledgerGeneratedAt: ledger.generatedAt,
    },
    gates, ruler: replay.ruler, fence: repair.fence,
    record: null, recordSource: null, notes,
  };
}

/**
 * 审查指纹只覆盖**证据本体**：链、六关、对齐尺、越界尺、规则。
 * 不含 generatedAt / corpus / record——否则每次重生成哈希都变，
 * 人刚审完的记录立刻「过期」，离线闭环永远合不上。
 * 证据任何一格变了（新运行、新 sha、新反证状态），指纹才变，旧裁决才失效。
 */
export function reviewSha256Of(ledger: ReviewLedger): string {
  const body = {
    version: ledger.version, tool: ledger.tool, reproId: ledger.reproId,
    rules: ledger.rules, chain: ledger.chain, gates: ledger.gates,
    ruler: ledger.ruler, fence: ledger.fence,
  };
  return createHash("sha256").update(JSON.stringify(body, null, 2)).digest("hex");
}

/** 审查记录回流：绑定哈希 + 指认证据格 + 驳回必须写理由。三条都过才接受。 */
export function validateRecord(raw: unknown, ledger: ReviewLedger, reviewSha256: string): ReviewRecord {
  const parsed = ReviewRecordSchema.safeParse(raw);
  if (!parsed.success) throw new Error("REVIEW_RECORD_INVALID");
  const record = parsed.data;
  if (record.reproId !== ledger.reproId) throw new Error("REVIEW_RECORD_WRONG_CHAIN");
  if (record.reviewSha256 !== reviewSha256) throw new Error("REVIEW_RECORD_STALE");
  const seen = new Set<GateId>();
  for (const decision of record.decisions) {
    if (seen.has(decision.gate)) throw new Error("REVIEW_DECISION_DUPLICATE");
    seen.add(decision.gate);
    const gate = ledger.gates.find(item => item.id === decision.gate);
    if (gate === undefined) throw new Error("REVIEW_BASIS_UNKNOWN");
    const basis = decision.basis;
    const hit = gate.evidence.some(item => item.runId === basis.runId && item.file === basis.file && item.field === basis.field);
    if (!hit) throw new Error("REVIEW_BASIS_UNKNOWN");
    if (decision.decision === "reject" && decision.note.trim() === "") throw new Error("REVIEW_NOTE_REQUIRED");
  }
  return record;
}

const escapeHtml = (value: string): string => value
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const na = '<span class="na">未提供</span>';
const shortHash = (value: string | null): string => value === null ? "未哈希" : `${value.slice(0, 12)}…`;

function renderValue(value: string | number | boolean | null): string {
  if (value === null) return na;
  if (typeof value === "boolean") return value ? '<span class="yes">true</span>' : '<span class="no">false</span>';
  return escapeHtml(String(value));
}

function renderEvidence(cells: readonly EvidenceCell[]): string {
  if (cells.length === 0) return `<p class="na">本关证据：未提供。</p>`;
  const rows = cells.map(item => `<tr>
<td class="mono small">${escapeHtml(item.runId)}</td>
<td class="mono small">${escapeHtml(item.file)}</td>
<td class="mono small">${escapeHtml(item.field)}</td>
<td class="v">${renderValue(item.value)}</td>
<td class="mono small">${escapeHtml(shortHash(item.sha256))}</td></tr>`).join("\n");
  return `<table class="ev"><thead><tr><th>Run</th><th>文件</th><th>字段路径</th><th>值</th><th>sha256</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderFalsifiers(items: readonly Falsifier[]): string {
  if (items.length === 0) return `<p class="na">本关反证：未提供（没写反证等于没验）。</p>`;
  return `<ul class="fals">${items.map(item => `<li class="${item.state}">
<b>${escapeHtml(FALSIFIER_LABELS[item.state])}</b> ${escapeHtml(item.question)}
<div class="small">${escapeHtml(item.detail)}</div></li>`).join("\n")}</ul>`;
}

const GATE_CLASS: Record<GateVerdict, string> = { pass: "pass", fail: "fail", unknown: "unknown" };
const CONF_CLASS: Record<Confidence, string> = { verified: "pass", partial: "attention", unverified: "empty" };

function renderGate(gate: Gate): string {
  const decisions = gate.evidence.map((item, index) => `<option value="${index}">${escapeHtml(item.file)} · ${escapeHtml(item.field)}</option>`).join("");
  return `<article class="gate" id="gate-${gate.id}" data-gate="${gate.id}">
<header><h3>${escapeHtml(gate.title)}</h3>
<span class="b ${GATE_CLASS[gate.verdict]}">${VERDICT_LABELS[gate.verdict]}</span>
<span class="b ${CONF_CLASS[gate.confidence]}">${CONFIDENCE_LABELS[gate.confidence]}</span></header>
<p class="claim">${escapeHtml(gate.claim)}</p>
<div class="meta"><b>置信度依据</b>：${escapeHtml(gate.confidenceReason)}</div>
<div class="cols">
<div><h4>证据（可指认）</h4>${renderEvidence(gate.evidence)}</div>
<div><h4>反证（什么会推翻它）</h4>${renderFalsifiers(gate.falsifiers)}</div>
</div>
${gate.missing.length > 0 ? `<div class="meta"><b>缺</b>：${gate.missing.map(escapeHtml).join("；")}</div>` : ""}
${gate.rerun === null ? "" : `<div class="meta"><b>自己复跑</b>：<code class="mono">${escapeHtml(gate.rerun)}</code></div>`}
<div class="review" data-gate="${gate.id}">
<h4>人工裁决</h4>
<div class="row">
<select class="decision"><option value="">未裁决</option><option value="accept">采纳</option><option value="reject">驳回</option><option value="need-evidence">需补证</option></select>
<select class="basis"><option value="">必须指认一个证据格</option>${decisions}</select>
<input class="reviewer" placeholder="审查人" maxlength="120">
</div>
<textarea class="note" rows="2" maxlength="2000" placeholder="理由（驳回必填；采纳也建议写清你核对了哪一格）"></textarea>
</div></article>`;
}

function renderRuler(ruler: ReplayRuler | null): string {
  if (ruler === null) return `<p class="na">未提供：链上没有重放运行，画不出对齐尺。</p>`;
  if (ruler.steps.length === 0) return `<p class="na">未提供：verdict.json 里没有逐步哈希（旧版产物），不画假尺子。</p>`;
  const rows = ruler.steps.map(step => `<tr class="${step.match}">
<td class="v">${step.index}</td>
<td class="mono small">${step.recorded === null ? na : escapeHtml(step.recorded.slice(0, 16))}</td>
<td class="mono small">${step.observed === null ? na : escapeHtml(step.observed.slice(0, 16))}</td>
<td><span class="b ${step.match === "same" ? "pass" : step.match === "divergent" ? "fail" : "empty"}">${step.match === "same" ? "一致" : step.match === "divergent" ? "分叉" : step.match === "skipped" ? "录制未记哈希" : "未执行"}</span></td>
<td class="v dim">${step.deltaMeters === null ? na : escapeHtml(step.deltaMeters.toFixed(3))}</td></tr>`).join("\n");
  return `<div class="small">来源 <span class="mono">${escapeHtml(ruler.runId)}/verdict.json</span> · 首个分叉 ${ruler.divergenceIndex === null ? "无" : `第 ${ruler.divergenceIndex + 1} 步`} · 采样退化 ${ruler.degradedSteps === null ? "未提供" : `${ruler.degradedSteps} 步`}</div>
<table><thead><tr><th>步</th><th>录制 stateHash</th><th>重放 stateHash</th><th>对齐</th><th class="dim">位置偏移 m（不参与判定）</th></tr></thead><tbody>${rows}</tbody></table>
<div class="meta">最后一列刻意置灰：连续量会抖动，用它判分叉会制造假回归。它只上报，不裁决。</div>`;
}

function renderFence(fence: BlastFence | null): string {
  if (fence === null) return `<p class="na">未提供：链上没有修复运行，没有越界可查。</p>`;
  const row = (label: string, value: boolean | null, goodWhenFalse: boolean): string => {
    if (value === null) return `<tr><td>${escapeHtml(label)}</td><td>${na}</td><td class="small">产物没记，不当作 ${goodWhenFalse ? "false" : "true"}</td></tr>`;
    const good = goodWhenFalse ? !value : value;
    return `<tr><td>${escapeHtml(label)}</td><td><span class="b ${good ? "pass" : "fail"}">${String(value)}</span></td><td class="small">${good ? "未越界" : "越界：工具碰了不该碰的东西"}</td></tr>`;
  };
  return `<div class="small">来源 <span class="mono">${escapeHtml(fence.runId)}/verification.json</span> · provenance <span class="mono">${escapeHtml(fence.provenance ?? "未提供")}</span></div>
<table><thead><tr><th>围栏</th><th>值</th><th>判读</th></tr></thead><tbody>
${row("原项目被写入", fence.originalProjectWritten, true)}
${row("美术或地图被改", fence.artOrMapChanged, true)}
${row("保护文件未变", fence.protectedFilesUnchanged, false)}
<tr><td>替换文件数</td><td class="v">${fence.replacementFiles === null ? na : fence.replacementFiles}</td><td class="small">只允许改被点名的那一处</td></tr>
<tr><td>补丁体积</td><td class="v">${fence.patchBytes === null ? na : `${fence.patchBytes} 字节 / ${fence.patchLines ?? "?"} 行`}</td><td class="small mono">${fence.patchTargets.length === 0 ? "未提供" : escapeHtml(fence.patchTargets.join(" | "))}</td></tr>
</tbody></table>
<div class="meta">这一栏直接回答「我不想做就不要硬改硬加」：工具必须证明自己没碰美术、没碰地图、没写原项目。任何一格是 null，都只能算部分验证。</div>`;
}

function renderRecord(record: ReviewRecord | null, source: string | null): string {
  if (record === null) return `<p class="na">未审查：还没有回流的审查记录。页面下方的裁决区生成 JSON，存成文件后用 <code class="mono">review --record</code> 回流。</p>`;
  const labels: Record<ReviewDecision["decision"], string> = { accept: "采纳", reject: "驳回", "need-evidence": "需补证" };
  const rows = record.decisions.map(item => `<tr>
<td class="mono small">${escapeHtml(item.gate)}</td>
<td><span class="b ${item.decision === "accept" ? "pass" : item.decision === "reject" ? "fail" : "attention"}">${labels[item.decision]}</span></td>
<td class="mono small">${escapeHtml(item.basis.runId)} · ${escapeHtml(item.basis.file)} · ${escapeHtml(item.basis.field)}</td>
<td class="small">${escapeHtml(item.note.trim() === "" ? "（未写理由）" : item.note)}</td>
<td class="small">${escapeHtml(item.reviewer)}</td>
<td class="mono small">${escapeHtml(item.at)}</td></tr>`).join("\n");
  return `<div class="small">来源 <span class="mono">${escapeHtml(source ?? "未提供")}</span> · 绑定 reviewSha256 <span class="mono">${escapeHtml(shortHash(record.reviewSha256))}</span> · ${record.decisions.length} 条裁决</div>
<table><thead><tr><th>关卡</th><th>裁决</th><th>指认的证据格</th><th>理由</th><th>审查人</th><th>时间</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** L2：只渲染 L1。审查交互纯前端，不联网、不起服务。 */
export function renderReview(ledger: ReviewLedger, reviewSha256: string): string {
  const gates = ledger.gates.map(renderGate).join("\n");
  const strip = ledger.gates.map(gate => `<a class="chip ${GATE_CLASS[gate.verdict]}" href="#gate-${gate.id}">
<b>${escapeHtml(gate.id)}</b><span>${VERDICT_LABELS[gate.verdict]}</span><i class="${CONF_CLASS[gate.confidence]}">${CONFIDENCE_LABELS[gate.confidence]}</i></a>`).join("\n");
  const counts = {
    pass: ledger.gates.filter(gate => gate.verdict === "pass").length,
    fail: ledger.gates.filter(gate => gate.verdict === "fail").length,
    unknown: ledger.gates.filter(gate => gate.verdict === "unknown").length,
    verified: ledger.gates.filter(gate => gate.confidence === "verified").length,
    partial: ledger.gates.filter(gate => gate.confidence === "partial").length,
    unverified: ledger.gates.filter(gate => gate.confidence === "unverified").length,
  };
  const data = JSON.stringify({ ...ledger, reviewSha256 }).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PlayRaanger 审查台 · ${escapeHtml(ledger.reproId)}</title>
<style>
:root{--bg:#0f1216;--panel:#171b21;--line:#262c35;--text:#e6ebf2;--muted:#93a1b1;--pass:#3fb950;--fail:#f85149;--unknown:#d29922;--info:#58a6ff;--attention:#d29922;--empty:#6e7681}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif}
header.page{padding:20px 24px;border-bottom:1px solid var(--line)}
h1{margin:0 0 4px;font-size:18px}h3{margin:0;font-size:15px}
h4{margin:14px 0 8px;font-size:13px;color:var(--muted);font-weight:500}
.mono{font-family:ui-monospace,Consolas,monospace}.small{font-size:12px;color:var(--muted)}
.na{color:#8b949e;font-style:italic}.yes{color:var(--pass)}.no{color:var(--fail)}
.dim{opacity:.55}
section{padding:0 24px 24px}
.strip{display:flex;gap:8px;padding:14px 24px;flex-wrap:wrap}
.chip{display:flex;flex-direction:column;gap:2px;background:var(--panel);border:1px solid var(--line);border-left-width:3px;border-radius:8px;padding:8px 12px;text-decoration:none;color:var(--text);min-width:104px}
.chip.pass{border-left-color:var(--pass)}.chip.fail{border-left-color:var(--fail)}.chip.unknown{border-left-color:var(--unknown)}
.chip b{font-size:12px;text-transform:uppercase}.chip span{font-size:12px}.chip i{font-size:11px;font-style:normal}
.chip i.pass{color:var(--pass)}.chip i.attention{color:var(--attention)}.chip i.empty{color:var(--empty)}
.kpis{display:flex;gap:12px;padding:0 24px 16px;flex-wrap:wrap}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 16px;min-width:96px}
.kpi .n{font-size:22px;font-weight:600}.kpi .l{color:var(--muted);font-size:12px}
.gate{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 24px 16px}
.gate header{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.claim{margin:10px 0;font-size:14px}
.meta{color:var(--muted);font-size:12px;margin-top:8px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:14px}
table{width:100%;border-collapse:collapse;background:transparent;border:1px solid var(--line);border-radius:8px;overflow:hidden}
th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:500;font-size:12px}
tr:last-child td{border-bottom:none}
td.v{font-weight:600;white-space:nowrap}
.b{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid;white-space:nowrap}
.b.pass{color:var(--pass);border-color:var(--pass)}.b.fail{color:var(--fail);border-color:var(--fail)}
.b.unknown,.b.attention{color:var(--unknown);border-color:var(--unknown)}.b.empty{color:var(--empty);border-color:var(--empty)}
ul.fals{margin:6px 0 0;padding:0;list-style:none}
ul.fals li{border-left:3px solid var(--line);padding:6px 10px;margin-bottom:6px;background:#12161c;border-radius:0 6px 6px 0}
ul.fals li.cleared{border-left-color:var(--pass)}ul.fals li.triggered{border-left-color:var(--fail)}ul.fals li.unchecked{border-left-color:var(--empty)}
tr.divergent td{background:#2a1618}tr.same td{background:#131f16}tr.not-run td{opacity:.5}
.review{border-top:1px dashed var(--line);margin-top:12px;padding-top:8px}
.row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}
input,select,textarea{background:#12161c;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:inherit}
textarea{width:100%;resize:vertical}
.actions{display:flex;gap:8px;flex-wrap:wrap;padding:0 24px 16px}
button{background:#1f6feb;color:#fff;border:none;border-radius:8px;padding:8px 16px;font:inherit;cursor:pointer}
button.ghost{background:var(--panel);border:1px solid var(--line);color:var(--text)}
#out{width:calc(100% - 48px);margin:0 24px 24px;font-family:ui-monospace,Consolas,monospace;font-size:12px}
.notes{padding:0 24px 32px;color:var(--muted);font-size:12px}
.notes li{margin:3px 0}
code{background:#12161c;padding:1px 5px;border-radius:4px}
</style></head><body>
<header class="page"><h1>PlayRaanger 审查台 · <span class="mono">${escapeHtml(ledger.reproId)}</span></h1>
<div class="small">生成于 ${escapeHtml(ledger.generatedAt)} · 项目 ${escapeHtml(ledger.chain.projectId ?? "认不出身份")} · 平台 ${escapeHtml(ledger.chain.platform ?? "未提供")} · 链上 ${ledger.chain.runs.length} 个运行 · reach ${escapeHtml(ledger.chain.reach)}</div>
<div class="small">语料口径与看板一致：collected ${ledger.corpus.collected} · 认不出身份 ${ledger.corpus.unidentified} · limit ${ledger.corpus.limit} · 账本生成于 ${escapeHtml(ledger.corpus.ledgerGeneratedAt)}</div>
<div class="small">reviewSha256 <span class="mono">${escapeHtml(reviewSha256)}</span> · L2 只渲染 L1，视图层不产生新事实</div></header>

<div class="strip">${strip}</div>
<div class="kpis">
<div class="kpi"><div class="n">${counts.pass}</div><div class="l">主张成立</div></div>
<div class="kpi"><div class="n">${counts.fail}</div><div class="l">被反证推翻</div></div>
<div class="kpi"><div class="n">${counts.unknown}</div><div class="l">判不出</div></div>
<div class="kpi"><div class="n">${counts.verified}</div><div class="l">已验证</div></div>
<div class="kpi"><div class="n">${counts.partial}</div><div class="l">部分验证</div></div>
<div class="kpi"><div class="n">${counts.unverified}</div><div class="l">未验证</div></div>
</div>

<section><h3>两个轴，别混</h3>
<div class="small"><b>verdict</b>＝主张成立吗（成立 / 被推翻 / 判不出）；<b>confidence</b>＝证据够不够（已验证 / 部分验证 / 未验证）。
「确知没固化」是 <span class="b unknown">判不出</span> + <span class="b pass">已验证</span>——我们知道答案，答案是否。这和「不知道」是两回事。</div></section>

${gates}

<section><h3>回放对齐尺</h3>${renderRuler(ledger.ruler)}</section>
<section><h3>越界尺（工具有没有碰不该碰的）</h3>${renderFence(ledger.fence)}</section>
<section><h3>已回流的人工裁决</h3>${renderRecord(ledger.record, ledger.recordSource)}</section>

<section><h3>生成审查记录</h3>
<div class="small">裁决必须指认一个证据格；驳回必须写理由。页面不联网、不起服务：生成的 JSON 存成文件，再用 CLI 回流校验。</div></section>
<div class="actions">
<button id="gen">生成审查记录 JSON</button>
<button id="copy" class="ghost">复制</button>
<button id="clear" class="ghost">清空裁决</button>
</div>
<textarea id="out" rows="12" readonly placeholder="点「生成审查记录 JSON」。存成 runs/review-&lt;ts&gt;/record.json，然后：npm run cli -- review --chain ${escapeHtml(ledger.reproId)} --record &lt;路径&gt;"></textarea>

<section><h3>纪律</h3><ul class="notes">${ledger.rules.map(rule => `<li>${escapeHtml(rule)}</li>`).join("\n")}</ul></section>
<section><h3>本次附注</h3><ul class="notes">${ledger.notes.length === 0 ? "<li>无</li>" : ledger.notes.map(note => `<li>${escapeHtml(note)}</li>`).join("\n")}</ul></section>

<script id="review" type="application/json">${data}</script>
<script>
(function(){
  var ledger = JSON.parse(document.getElementById("review").textContent);
  var out = document.getElementById("out");
  function gates(){ return Array.prototype.slice.call(document.querySelectorAll(".review")); }
  document.getElementById("gen").addEventListener("click", function(){
    var decisions = [];
    var problems = [];
    gates().forEach(function(box){
      var id = box.getAttribute("data-gate");
      var decision = box.querySelector(".decision").value;
      if (!decision) return;
      var basisIndex = box.querySelector(".basis").value;
      var note = box.querySelector(".note").value;
      var reviewer = box.querySelector(".reviewer").value.trim();
      if (basisIndex === "") { problems.push(id + "：必须指认一个证据格"); return; }
      if (!reviewer) { problems.push(id + "：必须写审查人"); return; }
      if (decision === "reject" && !note.trim()) { problems.push(id + "：驳回必须写理由"); return; }
      var gate = null;
      ledger.gates.forEach(function(g){ if (g.id === id) gate = g; });
      var cell = gate.evidence[Number(basisIndex)];
      decisions.push({ gate: id, decision: decision,
        basis: { runId: cell.runId, file: cell.file, field: cell.field },
        note: note, reviewer: reviewer, at: new Date().toISOString() });
    });
    if (problems.length) { out.value = "未生成：\\n" + problems.join("\\n"); return; }
    if (!decisions.length) { out.value = "未生成：没有任何裁决。空记录不接受——「没审」不是「审过了」。"; return; }
    out.value = JSON.stringify({ version: "1", tool: "PlayRaanger", reproId: ledger.reproId,
      reviewSha256: ledger.reviewSha256, decisions: decisions }, null, 2);
  });
  document.getElementById("copy").addEventListener("click", function(){
    out.focus(); out.select();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(out.value).catch(function(){});
    }
  });
  document.getElementById("clear").addEventListener("click", function(){
    gates().forEach(function(box){
      box.querySelector(".decision").value = "";
      box.querySelector(".basis").value = "";
      box.querySelector(".note").value = "";
    });
    out.value = "";
  });
})();
</script>
</body></html>`;
}

export interface ReviewResult {
  directory: string;
  file: string;
  reviewFile: string;
  reviewSha256: string;
  reproId: string;
  gates: { id: GateId; verdict: GateVerdict; confidence: Confidence; falsifiersTriggered: number }[];
  rulerSteps: number;
  fence: boolean;
  record: { decisions: number; source: string } | null;
  notes: string[];
}

/** 写出三件套：index.html（L2）、review.json（L1）、review.sha256。 */
export async function runReview(
  root: string, runsDir: string | undefined, options: ReviewOptions,
): Promise<ReviewResult> {
  const ledger = await buildReview(root, runsDir, options);
  const directory = options.out ? dirname(options.out) : join(runsRoot(root, runsDir), `review-${Date.now()}`);
  const file = options.out ?? join(directory, "index.html");
  const reviewFile = join(directory, "review.json");
  // 指纹＝证据本体，与生成时间无关；记录回流后也不变（记录是附件，不是证据）。
  const reviewSha256 = reviewSha256Of(ledger);
  if (options.record !== undefined) {
    const text = await readFile(options.record, "utf8");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error("REVIEW_RECORD_INVALID");
    }
    const record = validateRecord(raw, ledger, reviewSha256);
    ledger.record = record;
    ledger.recordSource = options.record;
  }
  const reviewText = JSON.stringify(ledger, null, 2);
  await mkdir(directory, { recursive: true });
  await writeFile(reviewFile, reviewText);
  await writeFile(join(directory, "review.sha256"), `${reviewSha256}\n`);
  await writeFile(file, renderReview(ledger, reviewSha256));
  return {
    directory, file, reviewFile, reviewSha256,
    reproId: ledger.reproId,
    gates: ledger.gates.map(gate => ({
      id: gate.id, verdict: gate.verdict, confidence: gate.confidence,
      falsifiersTriggered: gate.falsifiers.filter(item => item.state === "triggered").length,
    })),
    rulerSteps: ledger.ruler === null ? 0 : ledger.ruler.steps.length,
    fence: ledger.fence !== null,
    record: ledger.record === null ? null : { decisions: ledger.record.decisions.length, source: options.record ?? "" },
    notes: ledger.notes,
  };
}

/** 只列链，不写文件：给人挑一条要审的。 */
export async function listChains(
  root: string, runsDir: string | undefined, options: { limit?: number; project?: string; build?: string } = {},
): Promise<{ chains: DefectChain[]; collected: number; unidentified: number }> {
  const ledger = await buildLedger(root, runsDir, {
    limit: options.limit ?? 500, project: options.project, build: options.build,
  });
  return { chains: ledger.defects, collected: ledger.corpus.collected, unidentified: ledger.corpus.unidentified };
}