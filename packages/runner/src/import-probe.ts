import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot } from "./paths.ts";
import { DEFAULT_VIEWPORT, WebGlAdapter } from "./webgl-adapter.ts";
import { draftFromUiRun, finalizeRepro, sampleObservation, type Repro, type UiRunStepInput } from "./repro.ts";
import { actAndSettle, runReproReplayRecord } from "./repro-replay.ts";

/**
 * 一键导入：三次探测（P0，2026-11-10）。
 *
 *   健康 → 能力 → 就绪
 *
 * 结论只有三档，必须区分清楚：
 * - `state-ready`：能拿状态（有桥 + legalActions 非空）→ 可做状态断言/复现；
 * - `patrol-only`：能打开、无桥 → 只能做 DOM/截图/控制台诊断，**不承诺状态一致**；
 * - `blocked`：打不开或不是 WebGL → 不做任何结论。
 *
 * 失败码具名，UI 可直接翻译成"下一步"，不抛原始堆栈给用户。
 */

export type ImportStatus = "state-ready" | "authorized-execution" | "patrol-only" | "blocked";

/**
 * 归因标签：把「只探测」和「授权后真的执行了动作」分开，避免拿探测结果冒充实测成绩。
 * - probe-only：默认探测 / healthOnly / 未真正执行任何一步 act；
 * - authorized-external-execution：显式 --make-repro 且真实执行了至少一步 act。
 */
export type ImportAttribution = "probe-only" | "authorized-external-execution";

export type ImportCode =
  | "OK_STATE_READY"
  | "OK_HEALTH_ONLY"
  | "BRIDGE_MISSING"
  | "URL_NOT_WEBGL"
  | "AUTH_REQUIRED"
  | "NETWORK_OR_CORS"
  | "HTTP_ERROR"
  | "NOT_READY"
  | "TIMEOUT";

export interface ImportCheck {
  name: "health" | "capability" | "readiness" | "repro-skeleton" | "execution-authorization";
  ok: boolean;
  detail: string;
}

export interface ImportResult {
  url: string;
  status: ImportStatus;
  code: ImportCode;
  checks: ImportCheck[];
  /** 能读到这些就说明可以按状态驱动。 */
  legalActions: string[];
  gpu: string | null;
  elapsedMs: number;
  /** 一键建 repro 的产物（`--repro` 且 state-ready 时才有）。 */
  reproId: string | null;
  /** 骨架重放是否 same；null = 没生成/没验证。 */
  verifiedSame: boolean | null;
  /** 归因：探测级 vs 授权外部页实测级；不冒充本地夹具的可复现结论。 */
  attribution: ImportAttribution;
}

const WEBGL_MARKERS = [
  /createUnityInstance/i,
  /\.unityweb/i,
  /unityLoader/i,
  /webgl/i,
  /<canvas/i,
];

/** 健康判据：纯函数，便于单测。 */
export function classifyHealth(input: {
  httpStatus: number | null;
  contentType: string | null;
  body: string;
  finalUrl: string;
  fetchError: string | null;
}): { ok: boolean; code: ImportCode; detail: string } {
  if (input.fetchError !== null) {
    return { ok: false, code: "NETWORK_OR_CORS", detail: `取不到页面：${input.fetchError}（可能是 CORS 或网络不可达）` };
  }
  if (input.httpStatus === 401 || input.httpStatus === 403) {
    return { ok: false, code: "AUTH_REQUIRED", detail: `HTTP ${input.httpStatus}：需要登录或授权` };
  }
  if (input.httpStatus !== null && input.httpStatus >= 400) {
    return { ok: false, code: "HTTP_ERROR", detail: `HTTP ${input.httpStatus}` };
  }
  if (/\/login|signin|auth/i.test(input.finalUrl)) {
    return { ok: false, code: "AUTH_REQUIRED", detail: `被重定向到登录页：${input.finalUrl}` };
  }
  const isHtml = (input.contentType ?? "").includes("html") || input.body.includes("<html");
  if (!isHtml) {
    return { ok: false, code: "URL_NOT_WEBGL", detail: `content-type 不是 HTML（${input.contentType ?? "unknown"}）` };
  }
  const hit = WEBGL_MARKERS.find(pattern => pattern.test(input.body));
  if (!hit) {
    return { ok: false, code: "URL_NOT_WEBGL", detail: "页面里没有 canvas / Unity WebGL 标记" };
  }
  return { ok: true, code: "OK_STATE_READY", detail: `页面含 WebGL 标记（${hit.source}）` };
}

/** 能力判据：有桥才谈状态。 */
export function classifyCapability(observation: Record<string, unknown> | null): {
  ok: boolean;
  code: ImportCode;
  legalActions: string[];
  detail: string;
} {
  const actions = observation?.legalActions;
  const list = Array.isArray(actions) ? actions.filter((item): item is string => typeof item === "string") : [];
  if (observation === null) {
    return { ok: false, code: "NOT_READY", legalActions: [], detail: "读不到桥发布的状态（可能没有 playranger 桥）" };
  }
  if (list.length === 0) {
    return { ok: false, code: "NOT_READY", legalActions: [], detail: "状态里 legalActions 为空：桥在，但游戏还没就绪" };
  }
  return { ok: true, code: "OK_STATE_READY", legalActions: list.slice(0, 50), detail: `legalActions ${list.length} 项` };
}

export interface ImportOptions {
  timeoutMs?: number;
  /** 只做 HTTP 探测，不启动浏览器（快速判断"是不是 WebGL 页面"）。 */
  healthOnly?: boolean;
  /** 探测通过后，真实执行两步并生成一条可重放的 repro 骨架。 */
  makeRepro?: boolean;
}

/**
 * 归因声明（report.md 与 CLI stdout 共用同一措辞，防止两处各写各的漂移）。
 * 机制验证版只绑定自带桥的本机外部页，不宣称「拉链接就能自动试玩测试」。
 */
export const EXTERNAL_EXECUTION_DISCLAIMER =
  "本结果为授权外部页实测/巡检级证据，不构成确定性闭环成绩，不冒充本地夹具的可复现结论";

/** loopback 判定：ipv4 / ipv6 / localhost，URL.hostname 对 ipv6 带方括号。 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * 白名单解析：PLAYRANGER_ALLOWED_EXTERNAL_HOSTS，逗号分隔，条目为主机名或 host:port。
 * 空串 / 未设置 = 未配置白名单（维持默认 env+https 两道闸，不收紧现有行为）。
 */
export function parseAllowedExternalHosts(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
}

/**
 * 白名单精确匹配：条目带端口时必须 host 与 port 全等（URL 默认端口不写出，
 * 因此 `example.com:443` 匹配不到 `https://example.com/`——写进白名单前先核对 URL 实际 host:port）；
 * 条目不带端口时只比主机名，任意端口放行。
 */
export function isExternalHostAllowed(hostname: string, port: string, allowed: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  const hostPort = port ? `${host}:${port}` : host;
  return allowed.some(entry => entry.includes(":") ? entry === hostPort : entry === host);
}

/**
 * 真实执行授权闸：只在 makeRepro 且非 healthOnly 时生效。
 * 本机 loopback 自带桥的页面默认允许；远程页必须显式 PLAYRANGER_ALLOW_EXTERNAL_EXECUTION=1，
 * 且强制 https（复用远程模型需 TLS 的同类纪律）。纯探测不受此限，仍可探测任意 http(s) URL。
 *
 * 可选白名单（不收紧默认行为）：仅当 PLAYRANGER_ALLOWED_EXTERNAL_HOSTS 已配置时，
 * 非 loopback 主机必须精确命中名单，否则 EXTERNAL_EXECUTION_HOST_NOT_ALLOWED；
 * 白名单未配置时维持原有 env + https 两道闸。
 */
export function checkExecutionAuthorization(url: URL, options: ImportOptions): void {
  if (options.makeRepro !== true || options.healthOnly === true) return;
  if (isLoopbackHost(url.hostname)) return;
  const whitelist = parseAllowedExternalHosts(process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS);
  if (whitelist.length > 0 && !isExternalHostAllowed(url.hostname, url.port, whitelist)) {
    throw new Error("EXTERNAL_EXECUTION_HOST_NOT_ALLOWED");
  }
  if (process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION !== "1") {
    throw new Error("EXTERNAL_EXECUTION_REQUIRES_EXPLICIT_CONSENT");
  }
  if (url.protocol !== "https:") {
    throw new Error("EXTERNAL_EXECUTION_REQUIRES_TLS");
  }
}

/**
 * 授权留痕：闸通过后写进 checks，让「为什么允许执行」在产物里可查，
 * 而不是只留在当次进程的环境变量里。拒绝路径不走这里（异常直接抛出）。
 * 独立窄类型：import 与 external-session 两处检查表都能无损收下。
 */
export interface AuthorizationCheck {
  name: "execution-authorization";
  ok: boolean;
  detail: string;
}

export function authorizationCheck(url: URL, options: ImportOptions): AuthorizationCheck {
  const envSet = process.env.PLAYRANGER_ALLOW_EXTERNAL_EXECUTION === "1";
  const whitelist = parseAllowedExternalHosts(process.env.PLAYRANGER_ALLOWED_EXTERNAL_HOSTS);
  const whitelistText = whitelist.length > 0 ? `已配置 ${whitelist.length} 项` : "未配置白名单";
  if (options.makeRepro !== true || options.healthOnly === true) {
    return {
      name: "execution-authorization", ok: true,
      detail: `纯探测：真实执行闸未启用（--make-repro 才生效），未执行任何动作；env ${envSet ? "已设置" : "未设置"}；${whitelistText}；目标 host=${url.host}`,
    };
  }
  if (isLoopbackHost(url.hostname)) {
    return {
      name: "execution-authorization", ok: true,
      detail: `授权通过：本机 loopback（${url.host}）默认允许；env ${envSet ? "已设置" : "未设置"}；${whitelistText}（本机不受白名单约束）`,
    };
  }
  return {
    name: "execution-authorization", ok: true,
    detail: `授权通过：env ${envSet ? "已设置" : "未设置"}；${whitelist.length > 0 ? `白名单命中（${url.host}）` : "未配置白名单"}；目标 host=${url.host}`,
  };
}

/**
 * 选哪两步做骨架：跳过 reset（它把状态清空，作为"第一条记录"没有信息量），
 * 取前两个动作，保持服务端返回顺序（可复现）。
 */
export function chooseSkeletonActions(actions: readonly string[]): string[] {
  return actions.filter(action => action !== "reset").slice(0, 2);
}

export async function runImport(
  rawUrl: string, root: string, options: ImportOptions = {}, runsDir?: string,
): Promise<ImportResult> {
  const startedAt = Date.now();
  const url = new URL(rawUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("IMPORT_URL_SCHEME_UNSUPPORTED");
  }
  // 授权闸在任何网络/浏览器动作之前：远程页没有显式同意就绝不进入执行分支。
  checkExecutionAuthorization(url, options);
  const timeoutMs = options.timeoutMs ?? 45_000;
  const checks: ImportCheck[] = [];
  // 授权闸已通过（拒绝路径在上面直接抛出）：留痕进 checks，产物里可查「为什么允许执行」。
  checks.push(authorizationCheck(url, options));

  // 1) 健康
  let health: { ok: boolean; code: ImportCode; detail: string };
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(Math.min(15_000, timeoutMs)),
      headers: { "user-agent": "PlayRanger-import" },
    });
    const text = (await response.text()).slice(0, 524_288);
    health = classifyHealth({
      httpStatus: response.status,
      contentType: response.headers.get("content-type"),
      body: text,
      finalUrl: response.url,
      fetchError: null,
    });
  } catch (error) {
    health = classifyHealth({
      httpStatus: null, contentType: null, body: "", finalUrl: url.href,
      fetchError: String((error as Error).message).slice(0, 200),
    });
  }
  checks.push({ name: "health", ok: health.ok, detail: health.detail });
  if (!health.ok || options.healthOnly) {
    return {
      url: url.href,
      status: health.ok ? "patrol-only" : "blocked",
      code: health.ok && options.healthOnly ? "OK_HEALTH_ONLY" : health.code,
      checks, legalActions: [], gpu: null, elapsedMs: Date.now() - startedAt,
      reproId: null, verifiedSame: null, attribution: "probe-only",
    };
  }

  // 2) 能力 + 3) 就绪（同一会话里判断，避免开两次浏览器）
  let adapter: WebGlAdapter | null = null;
  let observation: Record<string, unknown> | null = null;
  let gpu: string | null = null;
  let skeleton: Repro | null = null;
  /** 真实执行的 act 步数：归因标签只认真实发生过的执行，不认「开关开了但没走到」。 */
  let executedSteps = 0;
  try {
    const opened = await WebGlAdapter.open(url.href, DEFAULT_VIEWPORT);
    adapter = opened;
    const deadline = Date.now() + Math.max(5_000, timeoutMs - (Date.now() - startedAt));
    while (Date.now() < deadline) {
      try {
        observation = await adapter.observe<Record<string, unknown>>();
      } catch {
        observation = null;
      }
      const actions = observation?.legalActions;
      if (Array.isArray(actions) && actions.length > 0) break;
      await new Promise(resolvePromise => setTimeout(resolvePromise, 500));
    }
    try {
      gpu = (await adapter.gpuInfo()).renderer;
    } catch {
      gpu = null;
    }

    // 一键建 repro：真实执行两步并记录，不编造观测。
    if (options.makeRepro === true) {
      // 闭包捕获的是 let 的声明类型，用 opened（const、非 null）承接，
      // 避免 TS 按 null 处理，不需要额外的运行时判空。
      const bound = opened;
      const actions = Array.isArray(observation?.legalActions)
        ? (observation!.legalActions as unknown[]).filter((item): item is string => typeof item === "string")
        : [];
      const picks = chooseSkeletonActions(actions);
      if (picks.length > 0) {
        const recorded: UiRunStepInput[] = [];
        for (const target of picks) {
          const action = { type: "move_to", target, ticks: 900, actionId: `import:${target}` };
          const stepStartedAt = Date.now();
          await actAndSettle(bound, action, 25_000);
          executedSteps += 1;
          const settled = (await sampleObservation(() => bound.observe<Record<string, unknown>>())).value;
          recorded.push({
            action,
            waitMs: Math.min(60_000, Date.now() - stepStartedAt),
            state: settled,
          });
        }
        try {
          skeleton = finalizeRepro(draftFromUiRun({
            game: "imported",
            url: url.href,
            timestepMs: 200,
            settleMs: 200,
            prepareMs: 0,
            seed: "import-skeleton",
            sourceRef: "import.json",
            steps: recorded,
            passed: true,
            ruleIds: ["import.opened", "import.basic_actions"],
          }));
        } catch {
          // 远程授权页不满足 repro 的 loopback 约束（repro.ts 有意如此）。
          // 动作已真实执行且已计数，但骨架不能冒充本地夹具的可复现记录：
          // 不静默留空——追加失败 check，让报告/stdout 能解释「为什么没有 reproId」。
          checks.push({
            name: "repro-skeleton", ok: false,
            detail: "REPRO_INVALID: 远程 URL 不生成可复现骨架（loopback 约束）",
          });
          skeleton = null;
        }
      }
    }
  } catch (error) {
    checks.push({ name: "capability", ok: false, detail: String((error as Error).message).split(" ")[0] ?? "BRIDGE_MISSING" });
    checks.push({ name: "readiness", ok: false, detail: "未执行（浏览器未能打开）" });
    return {
      url: url.href, status: "blocked", code: "BRIDGE_MISSING",
      checks, legalActions: [], gpu: null, elapsedMs: Date.now() - startedAt,
      reproId: null, verifiedSame: null, attribution: "probe-only",
    };
  } finally {
    if (adapter !== null) await adapter.close().catch(() => undefined);
  }

  const capability = classifyCapability(observation);
  checks.push({ name: "capability", ok: observation !== null, detail: capability.detail });
  const ready = capability.ok;
  checks.push({
    name: "readiness", ok: ready,
    detail: ready ? `legalActions ${capability.legalActions.length} 项` : capability.detail,
  });

  // 远程授权页即使有真实 act/observe，也不能标 state-ready（那意味着本地夹具可复现的闭环成绩）。
  // 单独一档 authorized-execution：有真实执行，但无 repro 骨架、不可本地重放。
  const remoteAuthorized = executedSteps > 0 && !isLoopbackHost(url.hostname);
  const status: ImportStatus = remoteAuthorized
    ? "authorized-execution"
    : ready ? "state-ready" : "patrol-only";
  const code: ImportCode = ready ? "OK_STATE_READY" : capability.code;

  // 骨架必须能原样重放才算"可重放记录"；不能重放就如实标 false。
  let verifiedSame: boolean | null = null;
  if (skeleton !== null) {
    const verification = await runReproReplayRecord(skeleton, root, runsDir);
    verifiedSame = verification.state === "same";
  }

  const directory = join(runsRoot(root, runsDir), `import-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  const result: ImportResult = {
    url: url.href, status, code, checks,
    legalActions: capability.legalActions, gpu, elapsedMs: Date.now() - startedAt,
    reproId: skeleton?.id ?? null,
    verifiedSame,
    attribution: executedSteps > 0 ? "authorized-external-execution" : "probe-only",
  };
  if (skeleton !== null) {
    await writeFile(join(directory, "repro.json"), JSON.stringify(skeleton, null, 2));
  }
  await writeFile(join(directory, "import.json"), JSON.stringify(result, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Import probe",
    "",
    `- URL：${url.href}`,
    `- 结论：**${status}**（${code}）`,
    `- 归因：**${result.attribution}**`,
    result.attribution === "authorized-external-execution"
      ? `- ${EXTERNAL_EXECUTION_DISCLAIMER}。`
      : "- 本结果仅为探测/巡检级证据，未执行任何动作，不构成确定性闭环成绩，不冒充本地夹具的可复现结论。",
    ...(status === "authorized-execution"
      ? ["- 有真实 act/observe，但无 repro 骨架、不可本地重放；不构成确定性闭环成绩。"]
      : []),
    "",
    "| 探测 | 结果 | 说明 |",
    "|---|---|---|",
    ...checks.map(check => `| ${check.name} | ${check.ok ? "PASS" : "FAIL"} | ${check.detail} |`),
    "",
    "## 四档含义",
    "",
    "- `state-ready`：有桥且 legalActions 非空 → 可做状态断言、复现、最小化（本地夹具可复现的闭环成绩）。",
    "- `authorized-execution`：授权外部页有真实 act/observe，但无 repro 骨架、不可本地重放；不构成确定性闭环成绩。",
    "- `patrol-only`：页面能开但读不到状态 → **只能** DOM/截图/控制台诊断，不承诺状态一致。",
    "- `blocked`：不是 WebGL 页面或不可达 → 不做任何结论。",
    "",
    "## 边界",
    "",
    "- 只支持 http(s) 且浏览器可访问的构建；需要登录的只支持手动登录一次。",
    "- 不注入任何脚本、不修改对方页面；桥由被测项目自己提供。",
    ...(result.reproId === null ? [] : [
      "",
      "## 一键 repro",
      "",
      `- 记录：\`${result.reproId}\``,
      `- 重放验证：**${result.verifiedSame === true ? "same（可原样重放）" : "未通过（记录不可信，需人工核查）"}**`,
    ]),
  ].join("\n"));

  return result;
}
