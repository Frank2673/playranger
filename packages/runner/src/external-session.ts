import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot } from "./paths.ts";
import { DEFAULT_VIEWPORT, WebGlAdapter } from "./webgl-adapter.ts";
import { actAndSettle } from "./repro-replay.ts";
import { sampleObservation } from "./repro.ts";
import { appendSessionLine } from "./session-persistence.ts";
import {
  authorizationCheck, checkExecutionAuthorization, EXTERNAL_EXECUTION_DISCLAIMER,
  type ImportAttribution,
} from "./import-probe.ts";

/**
 * external-session：对带 PlayRanger 桥的授权页面做有界多步试玩（机制验证版，2026-11-17）。
 *
 * 与 import --make-repro 的两步演示不同，这里跑一个**有界**的试玩会话：
 * 每轮从 observation.legalActions 选一个动作 → act → settle → 采样观测，逐行落盘哈希链。
 *
 * 诚实边界（铁律，不允许放宽）：
 * - 不接 oracle / repair / 违规判定：只记录步骤与观测，**不判对错**；
 * - 会话层（session-service.ts 的 start()）不动：这是独立落盘的证据记录，不是可恢复会话；
 * - 无桥就是 blocked（BRIDGE_NOT_FOUND）+ probe-only，不冒充执行过；
 * - 归因沿用两档 probe-only | authorized-external-execution；报告必带免责声明原文。
 */

export const DEFAULT_EXTERNAL_SESSION_STEPS = 12;
export const DEFAULT_EXTERNAL_SESSION_TIME_MS = 60_000;

export type ExternalSessionStatus = "executed" | "blocked";
export type ExternalSessionCode = "OK_EXECUTED" | "BRIDGE_NOT_FOUND" | "NOT_READY";

export type ExternalSessionStopReason = "step-limit" | "time-limit" | "no-legal-actions" | "execution-error";

export interface ExternalSessionCheck {
  name: "execution-authorization" | "bridge" | "readiness" | "steps";
  ok: boolean;
  detail: string;
}

export interface ExternalSessionOptions {
  /** 步数硬上限（1..100）；默认 12。 */
  steps?: number;
  /** 时长硬上限毫秒（1000..600000）；默认 60000。两个上限值都会写进结果字段。 */
  timeMs?: number;
}

export interface ExternalSessionResult {
  url: string;
  status: ExternalSessionStatus;
  code: ExternalSessionCode;
  checks: ExternalSessionCheck[];
  /** 与 patrol-schema.ts 的 targetKind 枚举对齐：这是外部游戏，不是自建夹具。 */
  targetKind: "external-game";
  attribution: ImportAttribution;
  /** 真实执行的 act 步数（上限之内实际发生的，不把开关开了当执行过）。 */
  executedSteps: number;
  /** 两个硬上限原样落进结果：审证据的人不用猜这次跑到哪为止。 */
  limits: { steps: number; timeMs: number };
  stopReason: ExternalSessionStopReason | null;
  elapsedMs: number;
  directory: string;
}

function normalizeLimits(options: ExternalSessionOptions): { steps: number; timeMs: number } {
  const steps = options.steps ?? DEFAULT_EXTERNAL_SESSION_STEPS;
  if (!Number.isSafeInteger(steps) || steps < 1 || steps > 100) {
    throw new Error("EXTERNAL_SESSION_STEPS_INVALID");
  }
  const timeMs = options.timeMs ?? DEFAULT_EXTERNAL_SESSION_TIME_MS;
  if (!Number.isSafeInteger(timeMs) || timeMs < 1000 || timeMs > 600_000) {
    throw new Error("EXTERNAL_SESSION_TIME_INVALID");
  }
  return { steps, timeMs };
}

/** 观测里取合法动作列表：非字符串项丢弃，与 import-probe 同口径。 */
function legalActionsOf(observation: Record<string, unknown> | null): string[] {
  const actions = observation?.legalActions;
  return Array.isArray(actions) ? actions.filter((item): item is string => typeof item === "string") : [];
}

/** 错误消息只留首个安全词做检查明细，不把原始文本写进产物。 */
function firstToken(error: unknown): string {
  const message = String((error as Error)?.message ?? "");
  return message.split(" ")[0]?.slice(0, 64) || "UNKNOWN";
}

export async function runExternalSession(
  rawUrl: string, root: string, options: ExternalSessionOptions = {}, runsDir?: string,
): Promise<ExternalSessionResult> {
  const startedAt = Date.now();
  const limits = normalizeLimits(options);
  const url = new URL(rawUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("EXTERNAL_SESSION_URL_SCHEME_UNSUPPORTED");
  }
  // 同一授权闸（env + https + 可选主机白名单）：拒绝路径直接抛出，不留任何产物。
  checkExecutionAuthorization(url, { makeRepro: true });

  const sessionId = `external-session-${Date.now()}`;
  const directory = join(runsRoot(root, runsDir), sessionId);
  await mkdir(directory, { recursive: true });
  const checks: ExternalSessionCheck[] = [];
  // 授权留痕：与 import 同一份闸、同一份措辞，产物里可查「为什么允许执行」。
  checks.push(authorizationCheck(url, { makeRepro: true }));

  let adapter: WebGlAdapter | null = null;
  let observation: Record<string, unknown> | null = null;
  const steps: { index: number; action: { type: string; target?: string; ticks?: number; actionId: string }; waitMs: number; state: unknown }[] = [];
  let stopReason: ExternalSessionStopReason | null = null;

  // 桥检测与 WebGlAdapter.open 同一判据：typeof window.playranger?.observe === "function"。
  // open 内部 waitForFunction 等不到桥会抛错；observe 失败同样视为无桥，绝不冒充执行。
  try {
    adapter = await WebGlAdapter.open(url.href, DEFAULT_VIEWPORT);
    observation = await adapter.observe<Record<string, unknown>>();
    checks.push({ name: "bridge", ok: true, detail: "window.playranger.observe 可用（与 webgl-adapter 同一判据）" });
  } catch (error) {
    checks.push({ name: "bridge", ok: false, detail: firstToken(error) });
    checks.push({ name: "readiness", ok: false, detail: "未执行（无桥或页面打不开）" });
    const result: ExternalSessionResult = {
      url: url.href, status: "blocked", code: "BRIDGE_NOT_FOUND", checks,
      targetKind: "external-game", attribution: "probe-only",
      executedSteps: 0, limits, stopReason: null, elapsedMs: Date.now() - startedAt, directory,
    };
    await writeArtifacts(directory, result, []);
    return result;
  }

  try {
    const deadline = startedAt + limits.timeMs;
    while (steps.length < limits.steps) {
      if (Date.now() >= deadline) {
        stopReason = "time-limit";
        break;
      }
      const actions = legalActionsOf(observation);
      if (actions.length === 0) {
        stopReason = "no-legal-actions";
        break;
      }
      // 顺序轮转选取（与服务端返回顺序一致，可复算）；跳过 reset（它会清空状态，作为试玩步骤没有信息量）。
      const pool = actions.filter(action => action !== "reset");
      const list = pool.length > 0 ? pool : actions;
      const target = list[steps.length % list.length]!.slice(0, 64);
      const action = {
        type: "move_to", target, ticks: 900,
        actionId: `external-session:${steps.length}:${target}`.slice(0, 64),
      };
      const stepStartedAt = Date.now();
      await actAndSettle(adapter, action, 25_000);
      const sample = await sampleObservation(() => adapter.observe<Record<string, unknown>>());
      observation = sample.value;
      const record = {
        index: steps.length, action,
        waitMs: Math.min(60_000, Date.now() - stepStartedAt),
        state: sample.value,
      };
      steps.push(record);
      // 逐行落盘 sha256 哈希链（session-persistence 的审计流水）：事后可验完整性，不是口头承诺。
      await appendSessionLine(join(directory, "session.jsonl"), {
        kind: "step", index: record.index, action: record.action,
        waitMs: record.waitMs, state: record.state,
      }, { sessionId, round: 0, attemptId: 1 });
      if (steps.length >= limits.steps) stopReason = "step-limit";
    }
  } catch (error) {
    // 中途执行失败（页面崩溃 / 桥失联）：如实停机，已执行的步骤与链保留，不回滚不粉饰。
    stopReason = "execution-error";
    checks.push({ name: "bridge", ok: false, detail: `中断：${firstToken(error)}` });
  } finally {
    if (adapter !== null) await adapter.close().catch(() => undefined);
  }

  const executedSteps = steps.length;
  const ready = legalActionsOf(observation).length > 0 || executedSteps > 0;
  checks.push({
    name: "readiness", ok: ready,
    detail: ready
      ? `legalActions 可用${executedSteps > 0 ? `，已执行 ${executedSteps} 步` : ""}`
      : "桥在但 legalActions 为空：游戏未就绪，无法开始试玩",
  });
  checks.push({
    name: "steps", ok: executedSteps > 0,
    detail: `执行 ${executedSteps} 步（步数上限 ${limits.steps}，时长上限 ${limits.timeMs}ms）`
      + `${stopReason === null ? "" : `，停止原因 ${stopReason}`}`,
  });

  const blocked = executedSteps === 0;
  const result: ExternalSessionResult = {
    url: url.href,
    status: blocked ? "blocked" : "executed",
    code: blocked ? "NOT_READY" : "OK_EXECUTED",
    checks,
    targetKind: "external-game",
    // 归因只认真实发生过的执行：executedSteps > 0 才是授权实测级。
    attribution: executedSteps > 0 ? "authorized-external-execution" : "probe-only",
    executedSteps, limits, stopReason,
    elapsedMs: Date.now() - startedAt, directory,
  };
  await writeArtifacts(directory, result, steps);
  return result;
}

/** 产物三件套：session.jsonl（哈希链步骤）/ summary.json（结果快照）/ report.md（含免责声明原文）。 */
async function writeArtifacts(
  directory: string, result: ExternalSessionResult,
  steps: readonly { index: number; action: unknown; waitMs: number; state: unknown }[],
): Promise<void> {
  await writeFile(join(directory, "summary.json"), JSON.stringify(result, null, 2));
  const blocked = result.status === "blocked";
  await writeFile(join(directory, "report.md"), [
    "# External session（有界多步试玩 · 机制验证版）",
    "",
    `- URL：${result.url}`,
    `- 结论：**${result.status}**（${result.code}）`,
    `- 归因：**${result.attribution}**`,
    `- targetKind：${result.targetKind}`,
    `- 执行：${result.executedSteps} 步（步数上限 ${result.limits.steps}，时长上限 ${result.limits.timeMs}ms）`
      + `${result.stopReason === null ? "" : `，停止原因 ${result.stopReason}`}`,
    `- ${EXTERNAL_EXECUTION_DISCLAIMER}。`,
    "- 本记录为**有界试玩记录，非 oracle 判定，非确定性闭环**：只记录步骤与观测，不判对错。",
    "",
    "| 检查 | 结果 | 说明 |",
    "|---|---|---|",
    ...result.checks.map(check => `| ${check.name} | ${check.ok ? "PASS" : "FAIL"} | ${check.detail} |`),
    "",
    ...(steps.length > 0
      ? ["| 步 | 动作 | waitMs |", "|---|---|---|",
        ...steps.map(step => `| ${step.index} | \`${JSON.stringify(step.action)}\` | ${step.waitMs} |`), ""]
      : []),
    "## 边界",
    "",
    "- 不接 oracle / repair / 违规判定：只记录步骤与观测，不判对错。",
    "- 会话层（session-service）未改动：这是独立落盘的证据记录，不是可恢复会话。",
    "- 授权与 import --make-repro 同一闸：env + https + 可选主机白名单（PLAYRANGER_ALLOWED_EXTERNAL_HOSTS）。",
    "- session.jsonl 每行带 sequence 与 sha256 哈希链；summary.json 是本次会话的结果快照。",
    ...(blocked ? ["", "- 本次为 blocked：无桥或未就绪，未执行任何动作，不冒充试玩实测。"] : []),
    "",
  ].join("\n"));
}
