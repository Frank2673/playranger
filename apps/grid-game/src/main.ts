import { createIcons, Play, RotateCcw, SkipForward, Download, ArrowUp, ArrowDown, ArrowLeft,
  ArrowRight, Bug, ScanEye, ShieldCheck, Cpu, Activity, Terminal, FlaskConical, FileCheck2, X, Square } from "lucide";
import { createInitialState, distance } from "./game/model.ts";
import { createWorld } from "./scene.ts";
import { GameSession } from "../../../packages/sdk-web/src/index.ts";
import { type ActionIntent, type EpisodeResult, type GameState, type StepRecord, type PlayrangerBridge } from "../../../packages/protocol/src/index.ts";
import { BaselinePlanner } from "../../../packages/runner/src/policy.ts";
import { runEpisode } from "../../../packages/runner/src/episode.ts";
import { envelope, verifyTransition } from "../../../packages/runner/src/oracle.ts";
import { replay } from "../../../packages/runner/src/replay.ts";
import { inspectOverflow } from "../../../packages/runner/src/vision.ts";
import { reportMarkdown } from "../../../packages/runner/src/report.ts";
import { parseGridLabVisualMode } from "./visual-mode.ts";
import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
<aside class="rail">
  <a class="brand-mark" href="/" title="PlayRanger" aria-label="PlayRanger">P<span>r</span></a>
  <div class="rail-button selected" title="测试工作台" aria-label="测试工作台"><i data-lucide="flask-conical"></i></div>
  <div class="rail-bottom"><span class="local-dot"></span><span>LOCAL</span></div>
</aside>
<div class="shell">
  <header class="topbar"><div class="brand"><strong>PlayRanger</strong><span class="version">DEV / 0.1</span></div>
    <span class="top-status"><span class="local-dot"></span>本地工作台</span></header>
  <main>
    <div class="page-heading"><div><div class="breadcrumb">测试夹具 / Grid Lab</div><h1>测试工作台</h1></div>
      <span class="date-label">DISCOVER → REPLAY → VERIFY</span></div>
    <section class="config-bar" aria-label="测试配置">
      <label>测试构建<select id="scenario"><option value="duplicate-reward">宝箱重复奖励 · 预置缺陷</option><option value="normal">正常构建 · 对照</option><option value="blocked-route">路径受阻 · 场景</option></select></label>
      <label>执行策略<select id="provider"><option value="baseline">规则探索基线 · 非 AI</option><option value="model">已配置模型 · 服务端调用</option></select></label>
      <button id="run" class="primary"><i data-lucide="play"></i>运行测试</button>
      <button id="stop" class="icon-button" title="停止运行" aria-label="停止运行" disabled><i data-lucide="square"></i></button>
    </section>
    <div class="metrics" aria-label="运行统计">
      <div><span>运行状态</span><strong id="status" class="state-ready">待运行</strong></div>
      <div><span>已执行动作</span><strong id="action-count">00</strong></div>
      <div><span>规则检查</span><strong id="check-count">00</strong></div>
      <div><span>确认违规</span><strong id="violation-count">00</strong></div>
      <div><span>模型调用</span><strong id="model-count">00</strong></div>
    </div>
    <div class="workspace">
      <section class="game-section">
        <div class="section-title"><div><i data-lucide="activity"></i><h2>运行现场</h2></div><span class="mono" id="tick-label">TICK 000</span></div>
        <div class="game-frame"><div id="world"></div><div class="world-badge"><span class="local-dot"></span>GRID LAB / TURN BASED</div></div>
        <div class="game-footer"><span><b id="coins">0</b> 金币 <span class="divider">/</span> <span id="key-status">未获得钥匙</span></span>
          <div><button id="step" class="icon-button" title="基线单步" aria-label="基线单步"><i data-lucide="skip-forward"></i></button><button id="reset" class="icon-button" title="重置场景" aria-label="重置场景"><i data-lucide="rotate-ccw"></i></button></div></div>
        <div class="manual-controls" aria-label="手动操作">
          <span class="small-label">手动输入</span>
          <button data-command="move_west" class="icon-button" title="向左" aria-label="向左"><i data-lucide="arrow-left"></i></button>
          <button data-command="move_north" class="icon-button" title="向上" aria-label="向上"><i data-lucide="arrow-up"></i></button>
          <button data-command="move_south" class="icon-button" title="向下" aria-label="向下"><i data-lucide="arrow-down"></i></button>
          <button data-command="move_east" class="icon-button" title="向右" aria-label="向右"><i data-lucide="arrow-right"></i></button>
          <button id="interact" class="text-button">交互</button>
        </div>
      </section>
      <aside class="evidence-section">
        <div class="section-title"><div><i data-lucide="terminal"></i><h2>执行证据</h2></div><span class="live-label">EVENT LOG</span></div>
        <div class="source-strip"><i data-lucide="cpu"></i><span id="source-label">规则基线 · 不计为 AI 能力</span></div>
        <div id="timeline" class="timeline" role="log" aria-live="polite"><div class="empty-log"><span class="empty-cross">＋</span><strong>尚无执行记录</strong><span>Grid Lab · episode-01</span></div></div>
        <div class="evidence-actions"><button id="replay" disabled><i data-lucide="rotate-ccw"></i>固定动作复现</button><button id="export" disabled title="导出完整初始状态与动作"><i data-lucide="download"></i>导出</button></div>
      </aside>
    </div>
    <section class="results-section">
      <div class="section-title"><div><i data-lucide="bug"></i><h2>缺陷与验证</h2></div><span class="small-label">冻结规则 / chest-v1</span></div>
      <div id="result-body" class="result-body"><span class="muted">尚未执行规则检查</span><span class="mono">chest.reward.once</span></div>
      <div class="result-toolbar"><button id="regression" disabled><i data-lucide="shield-check"></i>正常构建对照回归</button><button id="report" disabled><i data-lucide="file-check-2"></i>下载测试报告</button><button id="visual"><i data-lucide="scan-eye"></i>视觉几何检查</button></div>
      <div id="notice" class="notice" role="status" hidden></div>
    </section>
    <section id="visual-fixture" class="visual-fixture" hidden><div class="section-title"><h2>视觉检查夹具</h2><button id="close-visual" class="icon-button" aria-label="关闭视觉夹具" title="关闭"><i data-lucide="x"></i></button></div>
      <div class="visual-samples"><div><span class="small-label">预置裁切候选</span><div data-check-overflow="reward-title" class="clipped-sample">LEGENDARY REWARD CLAIMED</div></div><div><span class="small-label">正常省略号对照</span><div data-check-overflow="normal-ellipsis" class="ellipsis-sample">LEGENDARY REWARD CLAIMED</div></div></div>
      <p id="visual-result"></p></section>
    <footer class="page-footer"><span>PlayRanger / 开发预览</span><span>预置缺陷已披露 · 无随机源，种子不适用 · 修复需人工审阅</span></footer>
  </main>
</div>`;
createIcons({ icons: { Play, RotateCcw, SkipForward, Download, ArrowUp, ArrowDown, ArrowLeft,
  ArrowRight, Bug, ScanEye, ShieldCheck, Cpu, Activity, Terminal, FlaskConical, FileCheck2, X, Square } });

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const visualMode = parseGridLabVisualMode(window.location.search);
if (visualMode.compact) document.body.classList.add("visual-agent-mode");
if (visualMode.scenario) ($("#scenario") as HTMLSelectElement).value = visualMode.scenario;
let session = new GameSession(createInitialState(
  visualMode.scenario ?? (($("#scenario") as HTMLSelectElement).value as GameState["scenario"]),
  visualMode.seed ?? undefined,
));
let planner = new BaselinePlanner();
let latest: EpisodeResult | null = null;
let manualSteps: StepRecord[] = [];
let manualInitial = session.checkpoint();
let running = false;
let generation = 0;
let abort: AbortController | null = null;
let manualSequence = 0;
const world = createWorld($("#world"), session.inspect());
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const statuses: Record<EpisodeResult["status"], string> = {
  DEFECT_CONFIRMED: "发现违规", GAME_TERMINATED: "游戏终局",
  BUDGET_TRUNCATED: "预算结束", ENVIRONMENT_FAILURE: "执行失败",
};
function notice(text: string) { $("#notice").hidden = false; $("#notice").textContent = text; }
function setBusy(value: boolean) {
  running = value;
  for (const selector of ["#run", "#step", "#reset", "#scenario", "#provider", "#interact", "#replay", "#regression"]) {
    $(selector).toggleAttribute("disabled", value || (["#replay", "#regression"].includes(selector) && !latest));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-command]")) button.disabled = value;
  $("#stop").toggleAttribute("disabled", !value);
  $("#run").lastChild!.textContent = value ? "运行中…" : "运行测试";
}
function updateWorld() {
  const state = session.inspect();
  world.sync(state);
  $("#coins").textContent = String(state.coins);
  $("#key-status").textContent = state.hasKey ? "已获得钥匙" : "未获得钥匙";
  $("#tick-label").textContent = `TICK ${String(state.tick).padStart(3, "0")}`;
}
function logStep(step: StepRecord) {
  if ($("#timeline .empty-log")) $("#timeline").replaceChildren();
  const item = document.createElement("div");
  item.className = `event ${step.assertions.some(check => !check.passed) ? "event-failure" : ""}`;
  const number = document.createElement("span");
  number.className = "event-number"; number.textContent = String(step.after.tick).padStart(2, "0");
  const body = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = `${step.action.command}${step.action.targetId ? ` / ${step.action.targetId}` : ""}`;
  const text = document.createElement("p");
  text.textContent = step.assertions[0]?.message ?? step.reason;
  const state = document.createElement("span");
  state.className = "event-state";
  state.textContent = `${step.transition.fromStateId} → ${step.transition.toStateId}`;
  body.append(title, text, state); item.append(number, body);
  $("#timeline").append(item); $("#timeline").scrollTop = $("#timeline").scrollHeight;
}
function updateResult(result: EpisodeResult) {
  latest = result;
  const checks = result.steps.flatMap(step => step.assertions);
  const violations = checks.filter(check => !check.passed);
  $("#status").textContent = statuses[result.status];
  $("#status").className = violations.length ? "state-failed" : "state-ready";
  $("#action-count").textContent = String(result.steps.length).padStart(2, "0");
  $("#check-count").textContent = String(checks.length).padStart(2, "0");
  $("#violation-count").textContent = String(violations.length).padStart(2, "0");
  $("#model-count").textContent = String(result.modelCalls).padStart(2, "0");
  $("#source-label").textContent = result.provider.mode === "baseline" ? "规则基线 · 不计为 AI 能力" : `${result.provider.mode} / ${result.provider.model}`;
  $("#result-body").replaceChildren();
  const title = document.createElement("strong");
  title.textContent = violations.length ? "重复交互触发额外奖励" : checks.length ? "已执行检查中未发现奖励违规" : "当前轨迹尚未覆盖奖励规则";
  const detail = document.createElement("span");
  detail.className = "mono";
  detail.textContent = violations[0] ? `预期 +${violations[0].expected} / 实际 +${violations[0].actual}` : `${checks.length} checks`;
  $("#result-body").append(title, detail);
  for (const selector of ["#replay", "#export", "#report", "#regression"]) $(selector).removeAttribute("disabled");
  if (result.error) notice(`执行未完整完成：${result.error}`);
}
function reset() {
  generation++;
  const scenario = $("#scenario") as HTMLSelectElement;
  session = new GameSession(createInitialState(scenario.value as GameState["scenario"], visualMode.seed ?? undefined));
  planner = new BaselinePlanner(); latest = null; manualSteps = []; manualSequence = 0;
  manualInitial = session.checkpoint();
  $("#timeline").innerHTML = '<div class="empty-log"><span class="empty-cross">＋</span><strong>尚无执行记录</strong><span>Grid Lab · episode-01</span></div>';
  $("#status").textContent = "待运行"; $("#status").className = "state-ready";
  for (const id of ["#action-count", "#check-count", "#violation-count", "#model-count"]) $(id).textContent = "00";
  $("#result-body").innerHTML = '<span class="muted">尚未执行规则检查</span><span class="mono">chest.reward.once</span>';
  $("#notice").hidden = true;
  for (const id of ["#replay", "#export", "#report", "#regression"]) $(id).setAttribute("disabled", "");
  updateWorld();
}
async function actManual(intent: ActionIntent, reason = "手动输入；不是 AI。") {
  if (running || session.inspect().terminated) return;
  if (latest && latest.provider.mode !== "manual") {
    manualInitial = session.checkpoint(); manualSteps = []; manualSequence = session.inspect().tick;
    $("#timeline").replaceChildren();
  }
  const before = session.inspect();
  const action = envelope(intent, session.observe().stateId, ++manualSequence);
  const transition = session.act(action);
  const after = session.inspect();
  const step = { action, before, after, transition, assertions: verifyTransition(before, transition, after), reason };
  manualSteps.push(step); logStep(step); updateWorld();
  updateResult({ initial: manualInitial, steps: manualSteps,
    status: step.assertions.some(item => !item.passed) ? "DEFECT_CONFIRMED" : after.terminated ? "GAME_TERMINATED" : "BUDGET_TRUNCATED",
    provider: { mode: "manual", model: "manual-input" }, recoveries: [], modelCalls: 0, error: null });
}
$("#run").addEventListener("click", async () => {
  reset();
  setBusy(true); abort = new AbortController();
  const current = generation;
  try {
    $("#status").textContent = "执行中";
    const mode = $("#provider") as HTMLSelectElement;
    if (mode.value === "model") {
      $("#source-label").textContent = "请求本地服务端模型…";
      const response = await fetch("/api/model", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: session.inspect().scenario }), signal: abort.signal });
      if (!response.ok) throw new Error("模型未配置或请求失败。请在终端运行 npm run cli -- doctor 检查。");
      const result = await response.json() as EpisodeResult;
      if (current !== generation || abort.signal.aborted) return;
      for (const step of result.steps) {
        if (abort.signal.aborted) break;
        session.act(step.action); logStep(step); updateWorld(); await delay(100);
      }
      updateResult(result);
    } else {
      const result = await runEpisode(session, planner, { signal: abort.signal,
        onStep: async step => { logStep(step); updateWorld(); await delay(200); } });
      if (current === generation) updateResult(result);
    }
  } catch (error) {
    $("#status").textContent = "执行失败";
    notice(abort?.signal.aborted ? "运行已停止。" : error instanceof Error ? error.message : "执行失败");
  } finally { setBusy(false); }
});
$("#stop").addEventListener("click", () => abort?.abort());
$("#reset").addEventListener("click", reset);
$("#scenario").addEventListener("change", reset);
$("#step").addEventListener("click", async () => {
  const plan = await planner.plan(session.observe());
  await actManual(plan.action, plan.reason);
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-command]")) {
  button.addEventListener("click", () => void actManual({ command: button.dataset.command as ActionIntent["command"], targetId: null, durationTicks: 1 }));
}
function interactWithAdjacentChest() {
  const chest = session.inspect().chests.find(chest => distance(chest.position, session.inspect().player) <= 1);
  if (!chest) { notice("当前没有相邻的交互对象。"); return; }
  void actManual({ command: "interact", targetId: chest.id, durationTicks: 1 });
}
$("#interact").addEventListener("click", interactWithAdjacentChest);
document.addEventListener("keydown", event => {
  if (running || ["INPUT", "SELECT", "BUTTON"].includes((event.target as HTMLElement).tagName)) return;
  const map: Record<string, ActionIntent["command"]> = { ArrowUp: "move_north", ArrowDown: "move_south", ArrowLeft: "move_west", ArrowRight: "move_east" };
  if (map[event.key]) { event.preventDefault(); void actManual({ command: map[event.key]!, targetId: null, durationTicks: 1 }); }
  if (event.code === "KeyE") { event.preventDefault(); interactWithAdjacentChest(); }
});
$("#replay").addEventListener("click", () => {
  if (!latest) return;
  const result = replay(latest);
  notice(result.reproduced ? `原路径复现成功：${result.steps.length} 个动作，${result.violations} 条违规。未调用模型。`
    : result.completed ? "原路径执行完成，未复现原违规。" : `回放在第 ${result.divergenceIndex} 步发生偏离。`);
});
$("#regression").addEventListener("click", () => {
  if (!latest) return;
  const result = replay(latest, "normal");
  notice(`正常构建对照：${result.steps.length} 个动作，${result.violations} 条违规。这是已有正常实现的回归，不是 AI 生成修复；实际补丁验证请使用 CLI repair。`);
});
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a"); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("#export").addEventListener("click", () => latest && download("playranger-case.json", JSON.stringify(latest, null, 2), "application/json"));
$("#report").addEventListener("click", () => latest && download("playranger-report.md", reportMarkdown(latest), "text/markdown"));
$("#visual").addEventListener("click", () => {
  $("#visual-fixture").hidden = false;
  const candidates = inspectOverflow($("#visual-fixture"));
  $("#visual-result").textContent = `几何检查发现 ${candidates.length} 个裁切候选；省略号正常对照已排除。来源：DOM geometry，未调用 VLM。`;
  $("#visual-fixture").scrollIntoView({ behavior: "smooth", block: "nearest" });
});
$("#close-visual").addEventListener("click", () => { $("#visual-fixture").hidden = true; });

// 桥形状与 window key 的单一事实源在 protocol/src/bridge.ts；此处只负责按契约注入。
// `satisfies` 让契约漂移在编译期暴露（例如漏掉 observe 或改错参数类型）。
window.playranger = {
  observe: () => session.observe(),
  act: action => { const result = session.act(action); updateWorld(); return result; },
  checkpoint: () => session.checkpoint(),
  restore: snapshot => { session.restore(snapshot); updateWorld(); },
} satisfies PlayrangerBridge;
