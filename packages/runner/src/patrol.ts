import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";
import { boundedJson, localGameUrl } from "./visual-evidence.ts";
import { probeGpuIdentity } from "./webgl-adapter.ts";
import { PatrolPlanSchema, PatrolResultSchema, type PatrolFinding, type PatrolPlan, type PatrolResult } from "./patrol-schema.ts";
import { patrolMarkdown, remediation } from "./patrol-report.ts";

/** 结果 Schema 的硬上限；留一条名额给「已截断」标记本身，否则标记永远写不进去。 */
const MAX_FINDINGS = 200;
const MAX_TRACKED = MAX_FINDINGS - 1;

/** 页面内采样器 `__playrangerProbe.summarize()` 的返回形状，与 patrol-schema 的 perf 字段一一对应。 */
interface FrameTimingSummary {
  totalFrames: number; sampledFrames: number; sampledMs: number;
  p50Ms: number; p95Ms: number; maxMs: number;
  stallCount: number; longTaskCount: number; longTaskTotalMs: number;
}

/**
 * 资源内容真值：一条同源响应的观测。只记元数据，正文绝不写入产物。
 * `byteLength` 仅对计划声明为 required 的路径读取；`bodyError` 表示无法确认，
 * 采不全时必须显式报 CAPTURE_INCOMPLETE，而不是「没发现异常」。
 */
export interface ResourceObservation {
  pathname: string;
  status: number;
  /** 原始 Content-Type 头；比较时用 normalizeMime 剥离参数。 */
  contentType: string;
  byteLength: number | null;
  bodyError: boolean;
  /**
   * 响应头声明的 Content-Length；chunked 时缺失。
   * 空响应体在 Chromium CDP 里没有 resource data，response.body() 必然取不到，
   * 此时用这个头作为「0 字节」的真值证据，并显式写明来源，不假装 body() 读到了。
   */
  contentLengthHeader?: number | null;
}

/** 剥离 "; charset=..." 等参数、大小写不敏感，只比较 media type 主体。 */
export function normalizeMime(value: string): string {
  return value.split(";")[0]!.trim().toLowerCase();
}

export interface ResourceTruthVerdict {
  path: string;
  code: "REQUIRED_RESOURCE_MISSING" | "RESOURCE_TYPE_MISMATCH" | "RESOURCE_EMPTY_BODY" | "CAPTURE_INCOMPLETE" | null;
  observed: string;
  expected: string;
}

export interface ResourceTruthSummary {
  required: number;
  /** 整轮出现同源响应的 required 条数；命中不等于内容正确。 */
  observed: number;
  missing: number;
  typeMismatch: number;
  emptyBody: number;
  captureIncomplete: number;
  verdicts: ResourceTruthVerdict[];
}

/**
 * 纯判定，不接触浏览器：给定 required 声明、整轮同源响应观测、被策略拦掉的 pathname，
 * 逐条给出结论与汇总。抽成纯函数是为了让判定逻辑可被单测直接覆盖，
 * 而不用「单测」去冒充需要真实浏览器与同源故障夹具的 e2e。
 */
export function evaluateResourceTruth(
  required: ReadonlyArray<{ path: string; mime: string }>,
  observations: ReadonlyArray<ResourceObservation>,
  blockedPaths: ReadonlySet<string> = new Set(),
): ResourceTruthSummary {
  const verdicts: ResourceTruthVerdict[] = [];
  const bump = { missing: 0, typeMismatch: 0, emptyBody: 0, captureIncomplete: 0 };
  let observedCount = 0;
  for (const item of required) {
    const expectedMime = normalizeMime(item.mime);
    // pathname 精确匹配：不做后缀、通配或包含匹配，避免把 /a.png 的响应算到 /b.png 上。
    const hits = observations.filter(entry => entry.pathname === item.path);
    if (hits.length === 0) {
      if (blockedPaths.has(item.path)) {
        verdicts.push({ path: item.path, code: null,
          observed: "该路径的请求被巡检同源策略阻止（POLICY_RESOURCE_BLOCKED），不计为产品缺资源。",
          expected: `声明为必需资源，期望 ${item.mime}。` });
      } else {
        bump.missing++;
        verdicts.push({ path: item.path, code: "REQUIRED_RESOURCE_MISSING",
          observed: "整轮没有出现该同源 pathname 的响应；页面可能根本没发起请求。",
          expected: `声明为必需资源，期望 ${item.mime}、200 且字节非空。` });
      }
      continue;
    }
    observedCount++;
    const ok = hits.filter(entry => entry.status === 200);
    if (ok.length === 0) {
      // 有请求但没有 200：RESOURCE_HTTP_ERROR 已覆盖，不重复判红，也不算真值通过。
      verdicts.push({ path: item.path, code: null,
        observed: `有 ${hits.length} 次同源响应，但没有 200（状态：${[...new Set(hits.map(entry => entry.status))].join("、")}）；由 RESOURCE_HTTP_ERROR 记录。`,
        expected: `声明为必需资源，期望 ${item.mime}、200 且字节非空。` });
      continue;
    }
    // 任一 200 响应 MIME 相符且字节非空即视为通过（重试后成功不该被误判）。
    const healthy = ok.some(entry => normalizeMime(entry.contentType) === expectedMime
      && !entry.bodyError && entry.byteLength !== null && entry.byteLength > 0);
    if (healthy) {
      verdicts.push({ path: item.path, code: null,
        observed: "至少一次 200 响应 MIME 相符且字节非空。",
        expected: `期望 ${item.mime}、200 且字节非空。` });
      continue;
    }
    // 采不全优先：读不到字节长度时不下产品缺陷结论。
    const unreadable = ok.find(entry => entry.bodyError || entry.byteLength === null);
    if (unreadable) {
      bump.captureIncomplete++;
      verdicts.push({ path: item.path, code: "CAPTURE_INCOMPLETE",
        observed: "200 响应的 response.body() 读取失败，字节长度无法确认；不以「未发现异常」代替结论。",
        expected: `成功读取 ${item.mime} 资源的实际字节长度。` });
      continue;
    }
    const mismatch = ok.find(entry => normalizeMime(entry.contentType) !== expectedMime);
    if (mismatch) {
      bump.typeMismatch++;
      verdicts.push({ path: item.path, code: "RESOURCE_TYPE_MISMATCH",
        observed: `HTTP 200，Content-Type=${mismatch.contentType || "(缺失)"}（归一化为 ${normalizeMime(mismatch.contentType) || "(缺失)"}），body ${mismatch.byteLength} 字节；可能是 SPA 回退成了 HTML 错误页。`,
        expected: `Content-Type 与声明 ${item.mime} 相符（剥离参数、忽略大小写），且字节非空。` });
      continue;
    }
    const empty = ok.find(entry => entry.byteLength === 0);
    if (empty) {
      bump.emptyBody++;
      const fromHeader = empty.contentLengthHeader === 0;
      verdicts.push({ path: item.path, code: "RESOURCE_EMPTY_BODY",
        observed: `HTTP 200，Content-Type=${empty.contentType || "(缺失)"}，body 0 字节。`
          + (fromHeader ? "字节长度由响应头 Content-Length: 0 确认（空响应体在浏览器 CDP 里取不到 body），不是 body() 实测值。" : ""),
        expected: `Content-Type 与声明 ${item.mime} 相符且字节长度大于 0。` });
      continue;
    }
    // 防御性兜底：既没通过也没命中任何已知异常，不能沉默。
    bump.captureIncomplete++;
    verdicts.push({ path: item.path, code: "CAPTURE_INCOMPLETE",
      observed: "200 响应的真值判定没有落到任何已知分支；不把这个结果当成通过。",
      expected: `成功确认 ${item.mime} 资源的类型与字节长度。` });
  }
  return { required: required.length, observed: observedCount, ...bump, verdicts };
}

export function patrolPlanHash(plan: PatrolPlan): string {
  const { url: rawUrl, buildLabel: _label, ...comparable } = plan;
  // 换构建地址（机器/端口）与换构建标签仍可比较。但 query 选中的是被测目标本身
  // （例如 `?level=6`），属于计划语义：不参与哈希的话，6 关的运行会和 7 关的基线
  // 互相对照，得出的「无回归」是假的。
  // 只在 query 非空时才加这个键——0.1 计划一律没有 query，哈希逐字节不变，旧基线不失效。
  const search = new URL(rawUrl).search;
  return sha256(canonical(search === "" ? comparable : { ...comparable, urlQuery: search }));
}

/**
 * 把报错文本规范化成「错误类」指纹。
 *
 * 旧实现把所有 console.error 记成同一个 location，于是 7 种不同的 WebGL 警告会塌缩成
 * 一条「发生了 9 次」——开发者拿不到任何可行动信息。这里保留语义（404 与 500 仍是两类），
 * 只抹掉会随运行变化的部分：UUID、长十六进制、时间戳、四位以上数字。
 */
export function normalizeErrorText(text: string): string {
  return text
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, "<uuid>")
    .replace(/\b[0-9a-fA-F]{8,}\b/g, "<hex>")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "<time>")
    .replace(/\b\d{4,}(?:\.\d+)?\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function errorSignature(text: string): string {
  return sha256(normalizeErrorText(text)).slice(0, 12);
}

/**
 * 仅在计划显式开启 capture 时使用。脱敏顺序有依赖：先吃掉「URL 里的凭据」，
 * 再吃掉整条 URL 的 query；反过来的话 query 会先把凭据一起带走，
 * 留下一个看起来干净、却已经丢了「这里本来有凭据」这一事实的 URL。
 */
export function redactErrorText(text: string): string {
  return text
    .replace(/(?:authorization|bearer|api[_-]?key|access[_-]?token|secret|token|password|passwd|pwd|cookie|session)\s*[:=]\s*\S+/gi, "<credential-redacted>")
    .replace(/\b(?:sk|pk|ghp|gho|ghs|xox[baprs]|AKIA)[-_A-Za-z0-9]{8,}\b/g, "<token-redacted>")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email-redacted>")
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>]*:[^\s"'<>]*@[^\s"'<>]+/g, "<url-with-credentials>")
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g, match => {
      try {
        const parsed = new URL(match);
        return `${parsed.origin}${parsed.pathname}${parsed.search ? "?<query-redacted>" : ""}`;
      } catch { return "<url-redacted>"; }
    })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** 帧时间对照。两侧都必须是硬件可解释的采样，否则给 reason 而不是给结论。 */
export function comparePatrolPerf(
  current: PatrolResult, baseline: PatrolResult,
): NonNullable<PatrolResult["comparison"]["perf"]> {
  const now = current.perf;
  const before = baseline.perf;
  const baselineP95Ms = before?.p95Ms ?? null;
  const currentP95Ms = now?.p95Ms ?? null;
  if (!now || !before) {
    return {
      status: "not-sampled", baselineP95Ms, currentP95Ms, ratio: null,
      reason: `至少一侧没有采集帧时间（当前${now ? "已采样" : "未采样"}，基线${before ? "已采样" : "未采样"}）；不能用未采样的那一侧宣称性能无回归。`,
    };
  }
  if (!now.hardwareRepresentative || !before.hardwareRepresentative) {
    const which = !now.hardwareRepresentative && !before.hardwareRepresentative ? "两侧都是"
      : !now.hardwareRepresentative ? "当前构建是" : "基线是";
    return {
      status: "incomparable", baselineP95Ms, currentP95Ms, ratio: null,
      reason: `${which}软件光栅化，帧时间量的是 CPU 光栅化耗时，跨构建不可比。`,
    };
  }
  return {
    status: "compared", baselineP95Ms, currentP95Ms,
    ratio: before.p95Ms > 0 ? Math.round((now.p95Ms / before.p95Ms) * 1000) / 1000 : null,
    reason: null,
  };
}

export function comparePatrol(current: PatrolResult, baseline: PatrolResult): PatrolResult["comparison"] {
  if (current.targetId !== baseline.targetId || current.targetKind !== baseline.targetKind
    || current.planSha256 !== baseline.planSha256) throw new Error("PATROL_BASELINE_INCOMPATIBLE");
  if (current.status === "incomplete" || baseline.status === "incomplete") throw new Error("PATROL_BASELINE_INCOMPLETE");
  const before = new Set(baseline.findings.map(item => item.fingerprint));
  const after = new Set(current.findings.map(item => item.fingerprint));
  return {
    status: "compared", baselineSha256: sha256(canonical(baseline)),
    introduced: [...after].filter(id => !before.has(id)),
    persistent: [...after].filter(id => before.has(id)),
    notObservedThisRun: [...before].filter(id => !after.has(id)),
    perf: comparePatrolPerf(current, baseline),
  };
}

export interface PatrolPlanCheck {
  valid: true;
  planSha256: string;
  targetId: string;
  targetKind: PatrolPlan["targetKind"];
  buildLabel: string;
  url: { href: string; origin: string; queryKeys: string[] };
  actionCount: number;
  assertionCount: number;
  timeoutMs: number;
  declaredWaitMs: number;
  budgetHeadroomMs: number;
  perf: { sampleMs: number; frameBudgetMs: number | null } | null;
  capture: { consoleText: boolean; pageErrorText: boolean };
  warnings: string[];
}

/** 不启动浏览器的计划预检：把「跑 30 秒才发现计划写错了」变成「立刻知道」。 */
export function checkPatrolPlan(raw: unknown, urlOverride?: string): PatrolPlanCheck {
  const parsed = PatrolPlanSchema.parse(raw);
  const plan = urlOverride ? PatrolPlanSchema.parse({ ...parsed, url: urlOverride }) : parsed;
  const url = localGameUrl(plan.url, plan.urlParams ?? []);
  const warnings: string[] = [];
  const assertions = plan.actions.filter(action => action.type.startsWith("assert"));
  const declaredWaitMs = plan.actions.reduce((sum, action) => sum + (action.type === "wait" ? action.ms : 0), 0);
  if (assertions.length === 0) warnings.push("计划里没有任何明确断言：即使全部步骤执行成功，结果也会被判为 incomplete。");
  if (declaredWaitMs >= plan.timeoutMs) warnings.push(`固定 wait 合计 ${declaredWaitMs}ms 已吃掉全部预算 ${plan.timeoutMs}ms，加载与截图没有时间余量。`);
  if (plan.perf && plan.timeoutMs - declaredWaitMs < plan.perf.sampleMs) {
    warnings.push(`perf.sampleMs=${plan.perf.sampleMs} 大于可用窗口 ${plan.timeoutMs - declaredWaitMs}ms，实际采样会被截短。`);
  }
  if (plan.capture?.consoleText || plan.capture?.pageErrorText) {
    warnings.push("已开启报错原文采集：写入产物的是脱敏摘要，但仍含页面自己的报错文本，请确认该页面不输出机密。");
  }
  if ((plan.urlParams?.length ?? 0) > 0 && url.search === "") warnings.push("声明了 urlParams 白名单，但 url 上没有任何 query 键。");
  if (plan.targetKind === "external-game" && assertions.length < 2) warnings.push("外部游戏只有一条断言时，覆盖面通常不足以支撑发布结论。");
  if (plan.resources) {
    const paths = plan.resources.required.map(item => item.path);
    const duplicates = [...new Set(paths.filter((path, index) => paths.indexOf(path) !== index))];
    if (duplicates.length > 0) warnings.push(`resources.required 里有重复 path（${duplicates.join("、")}）：同一路径会被重复声明与判定，建议合并成一条。`);
    const badMime = plan.resources.required.filter(item => !item.mime.includes("/"));
    if (badMime.length > 0) warnings.push(`resources.required 里有 ${badMime.length} 条 mime 不含 "/"，不像合法 Content-Type；请写成如 image/png 的形式（本条只是告警，不判失败）。`);
  }
  return {
    valid: true, planSha256: patrolPlanHash(plan), targetId: plan.targetId,
    targetKind: plan.targetKind, buildLabel: plan.buildLabel,
    url: { href: url.href, origin: url.origin, queryKeys: [...url.searchParams.keys()] },
    actionCount: plan.actions.length, assertionCount: assertions.length, timeoutMs: plan.timeoutMs,
    declaredWaitMs, budgetHeadroomMs: plan.timeoutMs - declaredWaitMs,
    perf: plan.perf ? { sampleMs: plan.perf.sampleMs, frameBudgetMs: plan.perf.frameBudgetMs ?? null } : null,
    capture: { consoleText: Boolean(plan.capture?.consoleText), pageErrorText: Boolean(plan.capture?.pageErrorText) },
    warnings,
  };
}

/**
 * 基线可用性预检。真跑时这些条件会让 `comparePatrol` 直接抛错，
 * 所以提前说出来，省掉一次「跑完 30 秒才发现基线不能用」。
 * 返回空数组表示可以对照。
 */
export function checkPatrolBaseline(check: PatrolPlanCheck, baseline: PatrolResult): string[] {
  const problems: string[] = [];
  if (baseline.targetId !== check.targetId) {
    problems.push(`基线属于项目 ${baseline.targetId}，当前计划是 ${check.targetId}；不能跨项目对照。`);
  }
  if (baseline.targetKind !== check.targetKind) {
    problems.push(`基线目标类型是 ${baseline.targetKind}，当前计划是 ${check.targetKind}。`);
  }
  if (baseline.planSha256 !== check.planSha256) {
    problems.push("基线的可比较计划哈希不同：步骤、视口、就绪选择器、预算或 query 目标变了，两次跑的不是同一个测试。");
  }
  if (baseline.status === "incomplete") {
    problems.push("基线本身没有完整执行；不能用缺失的覆盖宣称问题已修复。");
  }
  return problems;
}

export async function runPatrol(
  runsRoot: string, raw: unknown, baseline?: PatrolResult,
): Promise<{ directory: string; result: PatrolResult }> {
  const plan = PatrolPlanSchema.parse(raw);
  const url = localGameUrl(plan.url, plan.urlParams ?? []);
  // 这四个条件与 checkPatrolBaseline 是同一套判据（那边给人读，这边给错误码）；改一处要改两处。
  if (baseline && (baseline.targetId !== plan.targetId || baseline.targetKind !== plan.targetKind
    || baseline.planSha256 !== patrolPlanHash(plan))) throw new Error("PATROL_BASELINE_INCOMPATIBLE");
  if (baseline?.status === "incomplete") throw new Error("PATROL_BASELINE_INCOMPLETE");
  const directory = join(runsRoot, `patrol-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "plan.json"), JSON.stringify(plan, null, 2), { flag: "wx" });
  const started = Date.now();
  const result: PatrolResult = {
    version: "0.2", tool: "PlayRaanger", targetId: plan.targetId, targetKind: plan.targetKind,
    buildLabel: plan.buildLabel, planSha256: patrolPlanHash(plan), startedAt: new Date().toISOString(),
    elapsedMs: 0, status: "incomplete", actions: [], assertionsExecuted: 0, errorClasses: 0, findings: [], evidence: [],
    comparison: { status: "not-requested", baselineSha256: null, introduced: [], persistent: [], notObservedThisRun: [] },
    coverage: { browserInteraction: true, runtimeErrors: true, resourceResponses: true, visualSemantics: false,
      saveMigration: false, nativePlatforms: false, modifiesSource: false, modelCalled: false,
      frameTiming: Boolean(plan.perf), findingsTruncated: false, resourceContent: Boolean(plan.resources) },
    limitations: ["只覆盖显式计划，不自动通关，不覆盖存档迁移、原生设备或真实玩家体验。",
      "截图只留证，未调用 VLM，无法据此宣称美术风格正确。",
      "阻止跨源请求和 WebSocket，可能影响依赖外部资源的游戏；策略阻止与产品故障分开记录。",
      "报错默认只留规范化指纹；开启 capture 后写入的也是脱敏摘要，不是完整堆栈。",
      "截图可能包含项目未公开画面，保存在本地，不自动上传。"],
  };
  if (plan.perf) result.limitations.push("帧时间采样每帧多跑一次回调；软件光栅化下只记录不判红，不作为硬件性能结论。");
  // 只在真正声明了这一层时才写它的边界：未声明 resources 的结果保持逐字节不变。
  if (plan.resources) result.limitations.push("资源真值层只校验响应头与字节长度，不解析资源内容、不判断美术是否正确；命中不等于内容正确。");
  const findings = new Map<string, PatrolFinding>();
  let findingsTruncated = false;
  const add = (
    code: PatrolFinding["code"], severity: PatrolFinding["severity"], location: string,
    observed: string, expected: string,
    extra?: { signature?: string; excerpt?: string },
  ) => {
    const fingerprint = sha256(canonical({ targetId: plan.targetId, code, location }));
    const previous = findings.get(fingerprint);
    if (previous) {
      previous.occurrences++;
      if (extra?.excerpt && !previous.excerpt) previous.excerpt = extra.excerpt;
      return;
    }
    if (findings.size >= MAX_TRACKED) { findingsTruncated = true; return; }
    findings.set(fingerprint, {
      fingerprint, code, severity, location, observed, expected, occurrences: 1,
      ...(extra?.signature ? { signature: extra.signature } : {}),
      ...(extra?.excerpt ? { excerpt: extra.excerpt } : {}),
      methods: remediation(code),
    });
  };
  let browser: Awaited<ReturnType<typeof import("@playwright/test").chromium.launch>> | undefined;
  try {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ headless: true, channel: process.env.PLAYRANGER_BROWSER_CHANNEL });
    const context = await browser.newContext({ viewport: plan.viewport, serviceWorkers: "block", acceptDownloads: false });
    // 采样器必须在页面脚本之前装好，否则加载期的卡顿全部丢失。
    // 但包 rAF 本身有开销：计划没开 perf 就不装采样，避免给一次「性能中立」的巡检凭空加负担。
    await context.addInitScript((options: { sampleFrames: boolean }) => {
      const win = window as any;
      const frames: [number, number][] = [];
      const longTasks: number[] = [];
      let last: number | null = null;
      const tick = (now: number) => {
        if (last !== null && frames.length < 30000) frames.push([now, now - last]);
        last = now;
        requestAnimationFrame(tick);
      };
      if (options.sampleFrames) {
        requestAnimationFrame(tick);
        if (win.PerformanceObserver) {
          try {
            new win.PerformanceObserver((list: any) => {
              for (const entry of list.getEntries()) longTasks.push(entry.duration);
            }).observe({ entryTypes: ["longtask"] });
          } catch { /* 不支持 longtask 时计 0；只声明采集到的，不外推 */ }
        }
      }
      const runtime = { contextLost: false };
      document.addEventListener("webglcontextlost", () => { runtime.contextLost = true; }, true);
      win.__playrangerProbe = {
        runtime,
        canvasCount: () => document.querySelectorAll("canvas").length,
        summarize(sampleMs: number, stallThresholdMs: number) {
          const total = frames.length;
          const longTaskTotalMs = Math.round(longTasks.reduce((sum, value) => sum + value, 0));
          if (total === 0) {
            return { totalFrames: 0, sampledFrames: 0, sampledMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0,
              stallCount: 0, longTaskCount: longTasks.length, longTaskTotalMs };
          }
          const lastTime = frames[total - 1]![0];
          let start = 0;
          while (start < total && frames[start]![0] < lastTime - sampleMs) start++;
          const deltas = frames.slice(start).map(frame => frame[1]);
          const sorted = [...deltas].sort((a, b) => a - b);
          const pick = (quantile: number) => sorted.length === 0 ? 0
            : sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * quantile) - 1))]!;
          return {
            totalFrames: total, sampledFrames: deltas.length,
            sampledMs: Math.round(lastTime - (frames[start]?.[0] ?? lastTime)),
            p50Ms: Math.round(pick(0.5) * 100) / 100,
            p95Ms: Math.round(pick(0.95) * 100) / 100,
            maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
            stallCount: deltas.filter(delta => delta >= stallThresholdMs).length,
            longTaskCount: longTasks.length, longTaskTotalMs,
          };
        },
      };
    }, { sampleFrames: plan.perf !== undefined });
    const resourceId = (value: string): string => {
      try {
        const path = new URL(value).pathname;
        const extension = /\.[a-zA-Z0-9]{1,8}$/.exec(path)?.[0] ?? "";
        return `resource-${sha256(path).slice(0, 12)}${extension}`;
      } catch { return "invalid-resource"; }
    };
    const blocked = new Set<string>();
    // 资源内容真值采集容器：整轮同源响应的元数据 + 仅 required 路径的字节读取。
    const requiredPaths = new Set((plan.resources?.required ?? []).map(item => item.path));
    const resourceObservations: ResourceObservation[] = [];
    const resourceBodyReads: Promise<void>[] = [];
    await context.routeWebSocket("**/*", socket => {
      add("POLICY_RESOURCE_BLOCKED", "info", "websocket-policy", "测试策略阻止了 WebSocket。", "需要获准网络环境后重新测试。");
      socket.close();
    });
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === url.origin) return route.continue();
      blocked.add(route.request().url());
      add("POLICY_RESOURCE_BLOCKED", "info", resourceId(route.request().url()), "跨源资源被巡检策略阻止，不判为产品缺失。", "测试依赖需获准且可访问。");
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => {
      const text = String((error as Error | undefined)?.message ?? "");
      const signature = errorSignature(text);
      add("PAGE_ERROR", "high", `page-runtime:${signature}`,
        "页面产生未捕获脚本异常；已按错误类归并，同类只计一次，不同类不互相吞掉。", "该路径无未捕获异常。",
        { signature, ...(plan.capture?.pageErrorText ? { excerpt: redactErrorText(text) } : {}) });
    });
    page.on("console", message => {
      if (message.type() !== "error") return;
      const text = message.text();
      const signature = errorSignature(text);
      add("CONSOLE_ERROR", "medium", `console:${signature}`,
        "页面输出 console.error；已按错误类归并，不同错误类不会互相吞掉。", "没有未解释的控制台错误。",
        { signature, ...(plan.capture?.consoleText ? { excerpt: redactErrorText(text) } : {}) });
    });
    page.on("response", response => {
      if (response.status() >= 400) add("RESOURCE_HTTP_ERROR", "high", resourceId(response.url()),
        `同源请求响应 HTTP ${response.status()}。`, "必需资源响应成功且类型正确；可选资源需明确批准。");
      // 资源内容真值：只记录同源响应的元数据，绝不把正文写入产物。
      let pathname: string;
      try {
        const parsed = new URL(response.url());
        if (parsed.origin !== url.origin) return;
        pathname = parsed.pathname;
      } catch { return; }
      const headers = response.headers();
      const declared = headers["content-length"];
      const contentLengthHeader = declared !== undefined && /^\d+$/.test(declared) ? Number(declared) : null;
      const observation: ResourceObservation = {
        pathname, status: response.status(),
        contentType: headers["content-type"] ?? "",
        byteLength: null, bodyError: false, contentLengthHeader,
      };
      resourceObservations.push(observation);
      // 只对声明为 required 的路径、且 200 响应读取字节长度；读取尽早开始，避免页面导航后失效。
      if (plan.resources && requiredPaths.has(pathname) && observation.status === 200) {
        resourceBodyReads.push((async () => {
          try { observation.byteLength = (await response.body()).byteLength; }
          catch {
            // 空响应体在 Chromium CDP 里没有 resource data，body() 会抛
            // "No data found for resource with given identifier"。若响应头明确声明 0 字节，
            // 用这个头作为真值证据；否则保持「采不全」，绝不假装通过。
            if (observation.contentLengthHeader === 0) observation.byteLength = 0;
            else observation.bodyError = true;
          }
        })());
      }
    });
    page.on("requestfailed", request => {
      if (!blocked.has(request.url())) add("REQUEST_FAILED", "high", resourceId(request.url()), "同源请求在传输阶段失败。", "运行路径所需请求完成。");
    });
    const remaining = () => {
      const ms = plan.timeoutMs - (Date.now() - started);
      if (ms <= 0) throw new Error("PATROL_BUDGET_EXHAUSTED");
      return Math.min(5000, ms);
    };
    const screenshot = async () => {
      const file = `frame-${String(result.evidence.length).padStart(3, "0")}.png`;
      const data = await page.screenshot({ path: join(directory, file), timeout: remaining() });
      result.evidence.push({ file, sha256: sha256(data) });
      return file;
    };
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: remaining() });
    await page.locator(plan.readySelector).waitFor({ state: "visible", timeout: remaining() });
    await screenshot();

    // 运行期身份：区分「没画出来」「上下文丢了」「画出来了但是软件光栅化」三种完全不同的问题。
    const gpu = await probeGpuIdentity(page);
    const probe = await page.evaluate(() => {
      const holder = (window as any).__playrangerProbe;
      return { canvasCount: holder?.canvasCount() ?? 0, contextLost: Boolean(holder?.runtime?.contextLost) };
    });
    result.runtime = {
      canvas: probe.canvasCount > 0, webglAvailable: gpu.renderer !== "none",
      webglContextLost: probe.contextLost, gpu,
    };
    if (probe.contextLost) {
      add("WEBGL_CONTEXT_LOST", "high", "webgl-context",
        "页面触发了 webglcontextlost；渲染上下文已丢失，此后画面不可信。", "整个任务期间 WebGL 上下文保持有效。");
    }
    // 只有用户声明「这是真实游戏」时，没有画布才算缺陷。
    // test-fixture 与 tool-self-test 可以是任意本机页面（DOM 界面、文档页），
    // 此时 canvas 只是运行期事实，写进 runtime 与报告，不判红。
    if (!result.runtime.canvas && plan.targetKind === "external-game") {
      add("CANVAS_MISSING", "high", "document",
        "目标是已声明的外部游戏，但就绪后页面上没有任何 canvas 元素；被测目标可能没有真正进入渲染。",
        "游戏目标在就绪选择器可见时已经创建渲染画布。");
    }
    if (gpu.software) {
      add("SOFTWARE_RENDERER", "info", "gpu",
        `渲染器为软件光栅化（${gpu.renderer || gpu.vendor || "未知"}）；帧时间只反映本机 CPU 光栅化，不代表目标硬件。`,
        "性能结论需要在真实 GPU 上采集；本次不作为硬件性能判据。");
    }

    for (let index = 0; index < plan.actions.length; index++) {
      const action = plan.actions[index]!;
      const location = "selector" in action ? action.selector : action.type === "key" ? action.key : "clock";
      const entry: PatrolResult["actions"][number] = { index, type: action.type, location, status: "not-run", screenshot: null };
      result.actions.push(entry);
      let mismatch: string | null = null;
      try {
        const timeout = remaining();
        if (action.type === "click") await page.locator(action.selector).click({ timeout });
        if (action.type === "key") await page.keyboard.press(action.key);
        if (action.type === "wait") {
          if (action.ms > timeout) throw new Error("PATROL_BUDGET_EXHAUSTED");
          await page.waitForTimeout(action.ms);
        }
        if (action.type === "assert-visible" || action.type === "assert-text") {
          result.assertionsExecuted++;
          await page.locator(action.selector).waitFor({ state: "visible", timeout });
          if (action.type === "assert-text" && (await page.locator(action.selector).innerText({ timeout })).trim() !== action.equals) {
            throw new Error("PATROL_ASSERTION_MISMATCH");
          }
        }
        if (action.type === "assert-not-visible") {
          result.assertionsExecuted++;
          await page.locator(action.selector).first().waitFor({ state: "hidden", timeout });
        }
        if (action.type === "assert-count") {
          result.assertionsExecuted++;
          // 轮询而不是立即取值：UI 更新常晚于动作返回，立即取会造成假失败。
          const deadline = Date.now() + timeout;
          let count = await page.locator(action.selector).count();
          while (count !== action.equals && Date.now() < deadline) {
            await page.waitForTimeout(100);
            count = await page.locator(action.selector).count();
          }
          if (count !== action.equals) {
            // 数量不是敏感文本，写进报告才有诊断价值。
            mismatch = `匹配 ${action.selector} 的元素数量为 ${count}，计划要求 ${action.equals}。`;
            throw new Error("PATROL_ASSERTION_MISMATCH");
          }
        }
        entry.status = "passed";
      } catch {
        entry.status = "failed";
        add(action.type.startsWith("assert") ? "ASSERTION_FAILED" : "ACTION_FAILED", "high", `step-${index + 1}:${location}`,
          mismatch ?? (action.type === "assert-text"
            ? "指定节点的可见文本与计划中的精确预期不同；实际文本未写入以防泄露。"
            : "该步骤未在剩余预算内满足操作或可见性要求。"),
          action.type === "assert-text" || action.type === "assert-count"
            ? `${action.equals}` : "步骤在预算内执行且结果符合计划。");
      }
      entry.screenshot = await screenshot();
      try {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        if (overflow) add("HORIZONTAL_OVERFLOW", "medium", "document", "页面宽度超出当前视口，可能存在裁切或异常横向滚动。", "布局符合该视口；有意滚动需要单独批准。");
      } catch {
        // 页面已经不可用：不能让这一步的异常把整轮压成一条笼统的 incomplete。
        add("CAPTURE_INCOMPLETE", "high", "layout-probe",
          "横向溢出探测失败，页面在该步骤后已不可交互；后续检查未执行。", "布局探测能在每一步之后正常完成。");
        break;
      }
      if (entry.status === "failed" && !action.type.startsWith("assert")) break;
    }

    if (plan.perf) {
      const stallThresholdMs = Math.max((plan.perf.frameBudgetMs ?? 16) * 3, 100);
      try {
        const summary = await page.evaluate(
          ([sampleMs, threshold]: [number, number]) =>
            (window as any).__playrangerProbe?.summarize(sampleMs, threshold) ?? null,
          [plan.perf.sampleMs, stallThresholdMs] as [number, number],
        ) as FrameTimingSummary | null;
        if (!summary || summary.sampledFrames === 0) {
          add("CAPTURE_INCOMPLETE", "high", "perf-sampler",
            "计划要求采集帧时间，但采样器没有拿到任何帧；页面可能没有 requestAnimationFrame 循环，或采样被中断。",
            "开启 perf 时必须采到至少一帧，否则不产出性能结论。");
        } else {
          const hardwareRepresentative = !gpu.software;
          const frameBudgetMs = plan.perf.frameBudgetMs ?? null;
          const perf = {
            totalFrames: summary.totalFrames, sampledFrames: summary.sampledFrames, sampledMs: summary.sampledMs,
            p50Ms: summary.p50Ms, p95Ms: summary.p95Ms, maxMs: summary.maxMs,
            stallThresholdMs, stallCount: summary.stallCount,
            longTaskCount: summary.longTaskCount, longTaskTotalMs: summary.longTaskTotalMs,
            frameBudgetMs, overBudget: false, hardwareRepresentative,
          };
          result.perf = perf;
          // 软件光栅化下不判红：那是本机没给浏览器 GPU，不是构建变慢了。
          if (hardwareRepresentative && frameBudgetMs !== null && perf.p95Ms > frameBudgetMs) {
            perf.overBudget = true;
            add("PERF_BUDGET_EXCEEDED", "high", "frame-timing",
              `真实 GPU 上帧时间 p95=${perf.p95Ms}ms 超过预算 ${frameBudgetMs}ms`
              + `（p50=${perf.p50Ms}ms，卡顿帧 ${perf.stallCount}，长任务 ${perf.longTaskCount}）。`,
              `p95 帧时间不超过 ${frameBudgetMs}ms。`);
          }
        }
      } catch {
        add("CAPTURE_INCOMPLETE", "high", "perf-sampler",
          "帧时间采样读取失败；不产出性能结论，也不用上一次的数字顶替。", "开启 perf 时必须成功读到采样结果。");
      }
    }

    if (plan.resources) {
      // 等所有 body 读取结束再判定；读取失败会显式报 CAPTURE_INCOMPLETE，不假装通过。
      await Promise.allSettled(resourceBodyReads);
      const blockedPaths = new Set<string>();
      for (const value of blocked) {
        try { blockedPaths.add(new URL(value).pathname); } catch { /* 非法 URL 不当成策略证据 */ }
      }
      const truth = evaluateResourceTruth(plan.resources.required, resourceObservations, blockedPaths);
      result.resourceTruth = {
        required: truth.required, observed: truth.observed, missing: truth.missing,
        typeMismatch: truth.typeMismatch, emptyBody: truth.emptyBody,
        captureIncomplete: truth.captureIncomplete,
      };
      for (const verdict of truth.verdicts) {
        if (verdict.code) add(verdict.code, "high", `resource-truth:${verdict.path}`,
          verdict.observed, verdict.expected);
      }
    }

    const completed = result.actions.length === plan.actions.length && result.actions.every(action =>
      action.status === "passed" || (action.status === "failed" && action.type.startsWith("assert")));
    result.status = completed ? ([...findings.values()].some(finding => finding.severity !== "info") ? "issues-found" : "checks-passed") : "incomplete";
    if (result.assertionsExecuted === 0) {
      result.status = "incomplete";
      add("CAPTURE_INCOMPLETE", "high", "coverage", "计划没有执行明确断言，截图/按键成功不代表测试通过。", "至少执行一条与目标行为相关的明确断言。");
    }
    if ([...findings.values()].some(finding => finding.code === "POLICY_RESOURCE_BLOCKED")) result.status = "incomplete";
  } catch {
    add("CAPTURE_INCOMPLETE", "high", "patrol-runner", "巡检未完成；浏览器、加载、预算或环境需要核查。", "完整执行计划后才能判定。");
    result.status = "incomplete";
  } finally {
    await browser?.close();
    for (let index = result.actions.length; index < plan.actions.length; index++) {
      result.actions.push({ index, type: plan.actions[index]!.type, location: "not-executed", status: "not-run", screenshot: null });
    }
    if (findingsTruncated) {
      // 直接写入而不是走 add()：add() 此时一定已经满了。
      const location = "findings";
      const fingerprint = sha256(canonical({ targetId: plan.targetId, code: "FINDINGS_TRUNCATED", location }));
      if (!findings.has(fingerprint)) findings.set(fingerprint, {
        fingerprint, code: "FINDINGS_TRUNCATED", severity: "medium", location, occurrences: 1,
        observed: `异常条目达到上限 ${MAX_TRACKED} 条，之后的新错误类被丢弃；本次报告的错误类数量是下限而不是全部。`,
        expected: "异常条目未达上限，或已缩小任务范围让错误类完整可见。",
        methods: remediation("FINDINGS_TRUNCATED"),
      });
    }
    // 对照必须读完整的 findings：早一步算，introduced/persistent 会全是空的。
    result.findings = [...findings.values()];
    if (baseline && result.status !== "incomplete") {
      result.comparison = comparePatrol(result, baseline);
      const perf = result.comparison.perf;
      if (perf?.status === "compared" && perf.ratio !== null && perf.ratio >= 1.5
        && (perf.currentP95Ms ?? 0) >= 4) {
        // 性能回归是对照自己得出的结论；追加成一条异常条目，下一次运行就能拿它当基线。
        add("PERF_REGRESSION", "high", "frame-timing-baseline",
          `相同计划与视口下，p95 帧时间从基线 ${perf.baselineP95Ms}ms 变为 ${perf.currentP95Ms}ms（${perf.ratio}×）。`,
          "同一计划下 p95 帧时间不出现 1.5 倍以上的劣化。");
        result.findings = [...findings.values()];
      }
    }
    // 后置追加的条目（截断标记、性能回归）可能推翻结论；不允许带着 high/medium 说通过。
    if (result.status === "checks-passed" && result.findings.some(finding => finding.severity !== "info")) {
      result.status = "issues-found";
    }
    result.errorClasses = result.findings.filter(finding => finding.signature !== undefined).length;
    result.coverage = { ...result.coverage, findingsTruncated };
    result.elapsedMs = Date.now() - started;
    const validated = PatrolResultSchema.parse(result);
    const content = JSON.stringify(validated, null, 2);
    await writeFile(join(directory, "result.json"), content, { flag: "wx" });
    await writeFile(join(directory, "result.sha256"), sha256(content), { flag: "wx" });
    await writeFile(join(directory, "report.md"), patrolMarkdown(validated), { flag: "wx" });
  }
  return { directory, result };
}
export async function readPatrol(directory: string): Promise<PatrolResult> {
  const { readFile } = await import("node:fs/promises");
  const { withinRoot } = await import("./artifact.ts");
  const file = await withinRoot(directory, "result.json");
  const raw = await boundedJson(file, 2_000_000);
  const result = PatrolResultSchema.parse(raw);
  const text = await readFile(file, "utf8");
  const expected = (await readFile(await withinRoot(directory, "result.sha256"), "utf8")).trim();
  if (sha256(text) !== expected) throw new Error("PATROL_EVIDENCE_MISMATCH");
  for (const image of result.evidence) {
    const path = await withinRoot(directory, image.file);
    const { stat } = await import("node:fs/promises");
    if ((await stat(path)).size > 16_000_000) throw new Error("PATROL_EVIDENCE_MISMATCH");
    const data = await readFile(path);
    if (sha256(data) !== image.sha256) throw new Error("PATROL_EVIDENCE_MISMATCH");
  }
  return result;
}
