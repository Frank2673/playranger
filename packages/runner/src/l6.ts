import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_VIEWPORT, WebGlAdapter } from "./webgl-adapter.ts";
import { runsRoot } from "./paths.ts";
import {
  draftFromUiRun, finalizeRepro, reproDigest, sampleObservation, type UiRunStepInput,
} from "./repro.ts";

interface PlayerObs { x: number; y: number; z: number; grounded: boolean }
interface TokenObs { name: string; token: string; isDecoy: boolean; station: number; armed: boolean }
interface GateObs {
  pattern: string;
  submitted: string[];
  nextStation: number;
  sequenceValid: boolean;
  failCount: number;
}
interface PerfObs {
  p50Ms: number;
  p95Ms: number;
  avgMs: number;
  maxMs: number;
  samples: number;
  stalls: number;
  frame: number;
}
interface Observation {
  level: string;
  frame: number;
  player: PlayerObs | null;
  tokens: TokenObs[];
  gate: GateObs;
  legalActions: string[];
  status: string;
  actionId: string;
  /** 2026-11-09 起由 PlayRangerBridge 发布；旧构建没有该字段。 */
  perf?: PerfObs;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function actAndWait(
  adapter: WebGlAdapter,
  action: { type: string; target?: string; ticks?: number; actionId: string },
  timeoutMs = 25000,
): Promise<Observation> {
  await adapter.act(action);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(200);
    const obs = await adapter.observe<Observation>();
    if (obs.actionId === action.actionId
      && ["arrived", "timeout", "target_missing", "stopped"].includes(obs.status)) {
      return obs;
    }
  }
  return adapter.observe<Observation>();
}

export interface L6RunResult {
  directory: string;
  success: boolean;
  trap: boolean;
  finalStatus: string;
  p95Ms: number | null;
  gpu: string;
  softwareRenderer: boolean;
  perfPass: boolean | null;
  /** 浏览器侧诊断计数（完整内容在 artifact.json 的 diagnostics 字段）。 */
  consoleErrors: number;
  pageErrors: number;
  failedRequests: number;
  httpErrors: number;
  /** D2：本次运行同时产出一份复现记录（repro.json）。 */
  reproId: string;
  reproPath: string;
}

/**
 * L6 正则校验闭环（baseline 策略，不调用模型）：
 * 1) 正确路径 A -> B -> C -> 门，断言 SequenceValid；
 * 2) reset 后故意碰第一站诱饵，断言 FailCount 增加且 Submitted 清空；
 * 3) 落盘 initial state + actions + observations，供复现/证据。
 */
export async function runL6(url: string, root: string, runsDir?: string): Promise<L6RunResult> {
  const levelUrl = url.includes("level=")
    ? url
    : `${url}${url.includes("?") ? "&" : "?"}level=6`;
  const adapter = await WebGlAdapter.open(levelUrl);
  const actions: unknown[] = [];
  const observations: Observation[] = [];
  /** 复现记录只保留「动作 + 该步结束后的状态摘要」，不存帧号与性能窗口。 */
  const recorded: UiRunStepInput[] = [];
  const screenshots: string[] = [];
  const directory = join(runsRoot(root, runsDir), `l6-${Date.now()}`);
  const frames = join(directory, "frames");
  await mkdir(frames, { recursive: true });
  const shot = async (name: string): Promise<void> => {
    const file = join(frames, name);
    await adapter.screenshot(file);
    screenshots.push(name);
  };

  try {
    // 规则卡驻留 7s + 淡出 0.8s；等它退场再截，避免挡住 token/字符。
    await sleep(9000);
    let obs = await adapter.observe<Observation>();
    const initial = obs;
    const perfAtStart = obs.perf ?? null;
    await shot("initial.png");

    for (const target of ["Token_S1_A", "Token_S2_B", "Token_S3_C", "RegexGateBarrier"]) {
      const action = {
        type: "move_to",
        target,
        ticks: 900,
        actionId: `move:${target}`,
      };
      actions.push(action);
      const startedAt = Date.now();
      await actAndWait(adapter, action);
      // D4：录制与重放共用 sampleObservation（离散投影 + grounded 连续稳定 K 次）。
      obs = (await sampleObservation(() => adapter.observe<Observation>())).value;
      recorded.push({ action, waitMs: Date.now() - startedAt, state: obs });
      observations.push(obs);
      await shot(`after_${target.replace(/[^A-Za-z0-9_.-]/g, "_")}.png`);
    }
    const success = obs.gate.sequenceValid === true;
    await shot("gate.png");

    await adapter.act({ type: "reset", actionId: "reset" });
    actions.push({ type: "reset", actionId: "reset" });
    await sleep(1200);
    // reset 步同样走统一采样：六个步骤里任何一处用不同判据都会制造假分叉。
    obs = (await sampleObservation(() => adapter.observe<Observation>())).value;
    recorded.push({
      action: { type: "reset", actionId: "reset" },
      waitMs: 1200, state: obs,
    });
    await shot("after_reset.png");
    const decoy = obs.tokens.find(token => token.isDecoy && token.station === 0);
    let trap = false;
    if (decoy) {
      const action = {
        type: "move_to",
        target: decoy.name,
        ticks: 900,
        actionId: `move:${decoy.name}`,
      };
      actions.push(action);
      const startedAt = Date.now();
      await actAndWait(adapter, action);
      obs = (await sampleObservation(() => adapter.observe<Observation>())).value;
      recorded.push({ action, waitMs: Date.now() - startedAt, state: obs });
      observations.push(obs);
      await shot("after_decoy.png");
      trap = obs.gate.failCount >= 1 && obs.gate.submitted.length === 0;
    }

    // D2：把这次真实运行转成复现记录。PASSED 表示「正确路径应当仍然通过」，
    // 它同样会被 D7 固化成回归用例；只有真出现缺陷才记 DEFECT_CONFIRMED。
    const passed = success && (!decoy || trap);
    const repro = finalizeRepro(draftFromUiRun({
      game: "l6", url: levelUrl, timestepMs: 200, settleMs: 200, prepareMs: 9000,
      seed: "l6-baseline",
      viewport: { ...DEFAULT_VIEWPORT }, sourceRef: "artifact.json",
      steps: recorded, passed,
      ruleIds: [
        success ? "l6.sequence_valid" : "l6.sequence_invalid",
        ...(decoy ? [trap ? "l6.decoy_trap" : "l6.decoy_missed"] : []),
      ],
    }));
    await writeFile(join(directory, "repro.json"), JSON.stringify(repro, null, 2));

    // 帧时间：取「最后一条观测」的滚动窗口（240 帧），并记录渲染器身份以判断数字是否可解释。
    const perfAtEnd = obs.perf ?? null;
    const gpu = await adapter.gpuInfo();
    const softwareRenderer = /swiftshader|llvmpipe|software|microsoft basic render/i.test(gpu.renderer);
    const budgetP95Ms = Number(process.env.PLAYRANGER_PERF_P95_MS ?? "33.3");
    const perfPass = perfAtEnd === null || softwareRenderer ? null : perfAtEnd.p95Ms <= budgetP95Ms;
    const diagnostics = adapter.diagnostics();
    const consoleErrors = diagnostics.console.filter(item => item.type === "error").length;

    await writeFile(
      join(directory, "artifact.json"),
      JSON.stringify({
        provider: "baseline", url: levelUrl, initial, actions, observations, screenshots, success, trap,
        perf: { atStart: perfAtStart, atEnd: perfAtEnd, budgetP95Ms, pass: perfPass, gpu, softwareRenderer },
        diagnostics,
      }, null, 2),
    );
    await writeFile(
      join(directory, "report.md"),
      [
        "# L6 regex gate run",
        "",
        `- URL: ${levelUrl}`,
        `- Correct path valid: ${success}`,
        `- Decoy trap observed: ${trap}`,
        `- Final failCount: ${obs.gate.failCount}`,
        `- Final submitted: ${obs.gate.submitted.join(",") || "(empty)"}`,
        "",
        "## Repro",
        "",
        `- id: ${repro.id}`,
        `- steps: ${repro.steps.length} / outcome: ${repro.expected.outcome}`,
        `- digest: ${reproDigest(repro).slice(0, 16)}…`,
        "- PASSED 表示正确路径应当仍然通过；DEFECT_CONFIRMED 表示应重现缺陷。",
        "",
        "## Frame time (in-browser, rolling 240-frame window)",
        "",
        `- p50 / p95 / max: ${perfAtEnd ? `${perfAtEnd.p50Ms.toFixed(1)} / ${perfAtEnd.p95Ms.toFixed(1)} / ${perfAtEnd.maxMs.toFixed(1)} ms` : "(bridge did not report perf)"}`,
        `- Samples: ${perfAtEnd?.samples ?? 0}, stalls(>100ms): ${perfAtEnd?.stalls ?? 0}`,
        `- Renderer: ${gpu.renderer || "(unknown)"}`,
        softwareRenderer
          ? "- **软件渲染（SwiftShader/llvmpipe）：该帧时间不代表硬件性能，仅作回归对照。**"
          : "",
        `- Budget: p95 <= ${budgetP95Ms} ms -> ${perfPass === null ? "advisory (no comparable sample)" : perfPass ? "PASS" : "FAIL"}`,
        "",
        "## Browser diagnostics",
        "",
        `- console messages: ${diagnostics.console.length} (errors: ${consoleErrors})`,
        `- page errors: ${diagnostics.pageErrors.length}`,
        `- failed requests: ${diagnostics.failedRequests.length}`,
        `- http errors (4xx/5xx): ${diagnostics.httpErrors.length}`,
        ...diagnostics.console.filter(item => item.type === "error").slice(0, 3)
          .map(item => `- console error: ${item.text}${item.location ? ` @ ${item.location}` : ""}`),
        ...diagnostics.pageErrors.slice(0, 3).map(item => `- pageerror: ${item}`),
        ...diagnostics.failedRequests.slice(0, 3).map(item => `- requestfailed: ${item.url} ${item.error}`),
        ...diagnostics.httpErrors.slice(0, 3).map(item => `- http ${item.status}: ${item.url}`),
        "",
        "This is a baseline policy; it does not claim model-driven discovery.",
      ].filter(Boolean).join("\n"),
    );

    return {
      directory, success, trap, finalStatus: obs.status,
      p95Ms: perfAtEnd?.p95Ms ?? null,
      gpu: gpu.renderer,
      softwareRenderer,
      perfPass,
      consoleErrors,
      pageErrors: diagnostics.pageErrors.length,
      failedRequests: diagnostics.failedRequests.length,
      httpErrors: diagnostics.httpErrors.length,
      reproId: repro.id,
      reproPath: join(directory, "repro.json"),
    };
  } finally {
    await adapter.close();
  }
}
