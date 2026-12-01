import { createIcons, Play, Square, Download, RefreshCw, ScanEye, ArrowLeft, FileText } from "lucide";
import type { SessionView } from "../../../packages/protocol/src/control.ts";
import "./style.css";
import "./console.css";

interface VisualRunSnapshot {
  id: string;
  state: "running" | "completed" | "cancelled" | "failed";
  request: { gameId: "grid-lab" | "signal-sort"; fixture: string; seed: number; arm: "baseline" | "vlm" };
  providerFallback: false;
  startedAt: string;
  endedAt: string | null;
  elapsedMs: number;
  phase: string;
  status: "PASS" | "FAIL" | "STOPPED" | "INCONCLUSIVE" | null;
  reason: string | null;
  actions: number | null;
  attempts: number | null;
  illegalActions: number | null;
  modelCalls: number | null;
  latestFrame: { id: string; sha256: string; capturedAtMs: number; width: number; height: number } | null;
  reading: Record<string, unknown> | null;
  plan: { subgoalId: string; action: unknown; reason: string; complete: boolean } | null;
  authorizedAction: { action: unknown; controlId?: string | null } | null;
  oracleChecks: Array<{ id: string; status: string; frameIds: string[]; detail: string }> | null;
  reportAvailable: boolean;
  evidenceAvailable: boolean;
  errorCode: string | null;
}

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
<header class="topbar"><div class="brand"><strong>PlayRanger</strong><span class="version">LOCAL CONTROL</span></div><nav class="console-links" aria-label="作品体验"><a href="/visual-agent.html">纯视觉 Agent 证据</a><a href="/demo.html">播放演示视频</a><a href="/companion.html">大白 3D</a><a href="/index.html" class="back-link"><i data-lucide="arrow-left"></i>夹具工作台</a></nav></header>
<main class="control-main">
  <div class="page-heading"><div><div class="breadcrumb">工具 / 本地执行</div><h1>任务控制台</h1></div><span id="connection" class="small-label">检查服务…</span></div>
  <section class="config-bar">
    <label>被测对象<select id="game"><option value="grid-fixture">Grid Lab · 测试夹具</option><option value="grid-maze">Maze · 同契约测试夹具</option></select></label>
    <label>构建<select id="scenario"><option value="duplicate-reward">预置奖励缺陷</option><option value="normal">正常对照</option><option value="blocked-route">路径受阻</option></select></label>
    <label>决策来源<select id="provider"><option value="baseline">规则基线 · 非 AI</option><option value="model">真实模型 · 服务端配置</option></select></label>
    <button id="start" class="primary"><i data-lucide="play"></i>启动任务</button>
  </section>
  <div class="control-grid">
    <section><div class="section-title"><h2>运行队列</h2><button id="refresh" class="icon-button" title="刷新任务" aria-label="刷新任务"><i data-lucide="refresh-cw"></i></button></div><div id="sessions" class="sessions"></div></section>
    <section><div class="section-title"><h2>实时执行记录</h2><button id="cancel" disabled><i data-lucide="square"></i>取消任务</button></div>
      <dl id="summary" class="session-summary"></dl><ol id="events" class="events"></ol>
      <div class="result-toolbar"><button id="report" disabled><i data-lucide="file-text"></i>查看测试报告</button><button id="evidence" disabled><i data-lucide="download"></i>下载已校验证据</button></div></section>
  </div>
  <section class="results-section" id="pure-visual" data-state="idle" data-status="" data-actions="0">
    <div class="section-title"><h2>纯视觉 Agent · 真实浏览器试玩</h2><span id="visual-status" class="small-label">尚未启动</span></div>
    <div class="config-bar">
      <label>游戏 Profile<select id="visual-game"><option value="grid-lab">Grid Lab · 钥匙与宝箱</option><option value="signal-sort">Signal Sort · 信号匹配</option></select></label>
      <label>场景<select id="visual-fixture"><option value="normal">正常对照</option><option value="duplicate-reward">预置奖励缺陷</option><option value="blocked-route">路径受阻</option></select></label>
      <label>种子<input id="visual-seed" type="number" min="1" max="9999" step="1" value="1" inputmode="numeric" /></label>
      <label>规划器<select id="visual-arm"><option value="baseline">规则规划器 · 非 AI</option><option value="vlm">视觉模型 VLM · 服务端配置</option></select></label>
      <button id="visual-start" class="primary"><i data-lucide="play"></i>启动纯视觉试玩</button>
      <button id="visual-cancel" disabled><i data-lucide="square"></i>取消试玩</button>
    </div>
    <div id="visual-message" class="notice" hidden role="status"></div>
    <div class="visual-grid">
      <section><div class="section-title"><h3>最新截图 · 屏幕像素</h3><span id="visual-frame-meta" class="small-label">等待首帧截图…</span></div>
        <div class="visual-frame"><img id="visual-frame" alt="最新游戏截图" hidden /></div></section>
      <section><div class="section-title"><h3>运行状态</h3></div><dl id="visual-summary" class="session-summary visual-summary"></dl></section>
    </div>
    <div class="visual-panels">
      <section><h3>屏幕感知</h3><pre id="visual-reading" class="review-output">尚无屏幕感知</pre></section>
      <section><h3>规划与授权动作</h3><pre id="visual-plan" class="review-output">尚无规划</pre></section>
      <section><h3>判定依据（Oracle）</h3><ol id="visual-oracle" class="oracle-checks"><li>尚无判定结果</li></ol></section>
    </div>
    <div class="result-toolbar"><button id="visual-run-report" disabled><i data-lucide="file-text"></i>下载运行报告</button><button id="visual-run-evidence" disabled><i data-lucide="download"></i>下载可信证据 ZIP</button></div>
    <p class="visual-note">截图、感知、规划与授权动作均来自真实浏览器运行；Oracle 判定只用于验收展示，不反馈给规划器。</p>
  </section>
  <section class="results-section"><div class="section-title"><h2>测试过程与问题定位</h2></div><pre id="test-report" class="review-output"></pre></section>
  <section class="results-section"><div class="section-title"><h2>实际画面审查</h2><span id="vision-status" class="small-label">检查配置…</span></div>
    <div class="config-bar"><label>本地截图包<select id="visual-case"><option value="">未选择</option></select></label>
      <label>用户契约文件<input id="contract" value="examples/design-contract.json" maxlength="120" /></label>
      <button id="vision"><i data-lucide="scan-eye"></i>审查画面</button></div>
    <pre id="visual-report" class="review-output"></pre></section>
  <div id="message" class="notice" hidden role="status"></div>
  <footer class="page-footer"><span>被测对象：工具自有夹具；不控制 Regex Realm</span><span>真实模型未验证 · 不自动改源码 · 静态构建无任务 API</span></footer>
</main>`;
createIcons({ icons: { Play, Square, Download, RefreshCw, ScanEye, ArrowLeft, FileText } });
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as T;
let selected: string | null = null;
let sessions: SessionView[] = [];
let pollBusy = false;
// 签名缓存：render() 每秒重建 DOM，签名不变则跳过重建，避免进入动效每秒重放。
let summarySignature = "";
let eventsSignature = "";
// 跨重建记住每个会话上一次的真实 state，只在真实流转时点亮。
const lastSessionState = new Map<string, string>();
function message(text: string, tone: "error" | "ok" = "ok") {
  const node = $("message");
  node.hidden = false;
  node.textContent = text;
  node.classList.remove("msg-jolt");
  if (tone === "error") {
    void node.offsetWidth; // 强制回流，使连续错误也能重新触发一次性 jolt
    node.classList.add("msg-jolt");
  }
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/agent${path}`, {
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(path === "/visual-review" ? 90000 : 10000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP_${response.status}`);
  return data as T;
}
function render() {
  if ($("test-report").dataset.sessionId !== (selected ?? "")) {
    $("test-report").textContent = "";
    $("test-report").dataset.sessionId = selected ?? "";
  }
  $("sessions").replaceChildren();
  if (!sessions.length) $("sessions").textContent = "尚无运行任务";
  for (const session of sessions) {
    const button = document.createElement("button");
    button.className = `session-row ${session.id === selected ? "active" : ""} state-${session.state}`;
    button.dataset.sessionId = session.id;
    button.dataset.state = session.state;
    // 只有真实 state 与记忆不同（含首次出现）才一次性点亮；静止不闪。
    if (lastSessionState.get(session.id) !== session.state) button.classList.add("state-flash");
    lastSessionState.set(session.id, session.state);
    const title = document.createElement("strong"); title.textContent = `${session.gameId} / ${session.requestedProvider}`;
    const detail = document.createElement("span"); detail.textContent = `${session.state} · ${session.actions} 动作 · ${session.violations} 违规`;
    button.append(title, detail);
    button.addEventListener("click", () => { selected = session.id; render(); });
    $("sessions").append(button);
  }
  const current = sessions.find(session => session.id === selected);
  $("cancel").toggleAttribute("disabled", !current || current.state !== "running");
  $("evidence").toggleAttribute("disabled", !current?.caseId);
  $("report").toggleAttribute("disabled", !current?.caseId);
  const currentId = current?.id ?? "";

  // 证据格：字段签名不变就不重建，避免逐格落位动画每秒重放。
  const summaryEntries: [string, string][] = current ? [
    ["任务", current.id], ["状态", current.state], ["结果", current.outcome ?? "待执行"],
    ["动作", String(current.actions)], ["违规", String(current.violations)],
    ["模型调用", String(current.modelCalls)], ["轮次", String(current.rounds)],
    ["恢复事件", String(current.recoveries)],
    ["全部证据包", current.caseIds.join(" / ") || "尚未生成"],
    ["证据包", current.caseId ?? "尚未生成"], ["错误", current.errorCode ?? "无"],
  ] : [];
  const nextSummarySignature = current
    ? [currentId, ...summaryEntries.map(([key, value]) => `${key}=${value}`)].join("\u0001")
    : "";
  if (nextSummarySignature !== summarySignature) {
    summarySignature = nextSummarySignature;
    $("summary").replaceChildren();
    for (const [name, value] of summaryEntries) {
      const dt = document.createElement("dt"); dt.textContent = name;
      const dd = document.createElement("dd"); dd.textContent = value;
      $("summary").append(dt, dd);
    }
  }

  // 缺陷发现路径：events 长度 + 最后一条 sequence/type 不变就不重建。
  const lastEvent = current?.events[current.events.length - 1];
  const nextEventsSignature = current
    ? [currentId, String(current.events.length), String(lastEvent?.sequence ?? ""), lastEvent?.type ?? "", lastEvent?.detail ?? ""].join("\u0001")
    : "";
  if (nextEventsSignature !== eventsSignature) {
    eventsSignature = nextEventsSignature;
    $("events").replaceChildren();
    if (current) {
      for (const event of current.events) {
        const li = document.createElement("li");
        li.textContent = `${event.sequence} / ${event.type} / ${event.detail}`;
        // 只用真实字段标记失败：type=error，或 detail 中确有违规/失败语义。
        if (event.type === "error" || /违规|violation|error|失败|fail/i.test(event.detail)) li.classList.add("event-fail");
        $("events").append(li);
      }
    }
  }
  $("start").toggleAttribute("disabled", sessions.some(session => session.state === "running"));
}
async function refresh() {
  if (pollBusy) return;
  pollBusy = true;
  try { sessions = await request<SessionView[]>("/sessions"); selected ??= sessions[0]?.id ?? null; render(); }
  catch { $("connection").textContent = "任务 API 不可用"; }
  finally { pollBusy = false; }
}
$("start").addEventListener("click", async () => {
  $("start").setAttribute("disabled", "");
  try {
    const result = await request<SessionView>("/sessions", {
      gameId: $<HTMLSelectElement>("game").value, targetKind: "test-fixture",
      scenario: $<HTMLSelectElement>("scenario").value, provider: $<HTMLSelectElement>("provider").value,
      maxActions: 40, maxModelCalls: 40, maxMs: 120000,
    });
    selected = result.id; await refresh();
  } catch (error) { message(`任务未启动：${error instanceof Error ? error.message : "FAILED"}；没有回退到其他模型。`, "error"); }
  finally { render(); }
});
$("cancel").addEventListener("click", async () => {
  if (!selected) return;
  try { await request(`/sessions/${selected}/cancel`, {}); await refresh(); }
  catch { message("取消请求失败，任务状态未知，请刷新。", "error"); }
});
$("refresh").addEventListener("click", () => void refresh());
$("report").addEventListener("click", async () => {
  const current = sessions.find(session => session.id === selected);
  if (!current?.caseId) return;
  const id = current.id;
  try {
    const cases = await Promise.all(current.caseIds.map(caseId => request<{ report: string }>(`/cases/${caseId}`)));
    if (selected === id) $("test-report").textContent = `${id}\n\n` + cases.map(item => item.report).join("\n\n");
  } catch { message("报告读取失败或未通过证据校验，未显示旧结果。导出的旧报告不作为本次结果。", "error"); }
});
$("evidence").addEventListener("click", async () => {
  const current = sessions.find(session => session.id === selected);
  if (!current?.caseId) return;
  try {
    const cases = await Promise.all(current.caseIds.map(id => request(`/cases/${id}`)));
    const result = cases.length === 1 ? cases[0] : { sessionId: current.id, cases };
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url;
    a.download = `${cases.length === 1 ? current.caseId : current.id}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { message("证据未通过读取或版本校验，未导出。", "error"); }
});
$("vision").addEventListener("click", async () => {
  const caseId = $<HTMLSelectElement>("visual-case").value;
  if (!caseId) { message("先选择已采集的实际截图包，不用夹具画面替代你的游戏。", "error"); return; }
  $("vision").setAttribute("disabled", "");
  $("visual-report").textContent = "等待实际视觉模型响应…";
  try {
    const result = await request<{ report: string }>("/visual-review", {
      caseId, contractFile: $<HTMLInputElement>("contract").value,
    });
    $("visual-report").textContent = result.report;
  } catch (error) { $("visual-report").textContent = `视觉审查未完成：${error instanceof Error ? error.message : "FAILED"}。未编造场景观察，未修改游戏。`; }
  finally { $("vision").removeAttribute("disabled"); }
});

// ===== 纯视觉 Agent：真实浏览器截图 → 屏幕感知 → 规划 → 授权动作 → Oracle =====
const VISUAL_FIXTURES: Record<string, string[]> = {
  "grid-lab": ["normal", "duplicate-reward", "blocked-route"],
  "signal-sort": ["normal", "duplicate-submit"],
};
let visualSelected: string | null = null;
let visualSignature = "";
let visualFrameKey = "";
let visualPollBusy = false;
let visualPollErrorShown = false;
function visualMessage(text: string, tone: "error" | "ok" = "ok") {
  const node = $("visual-message");
  node.hidden = false;
  node.textContent = text;
  node.classList.remove("msg-jolt");
  if (tone === "error") {
    void node.offsetWidth;
    node.classList.add("msg-jolt");
  }
}
function syncVisualFixtures() {
  const fixtures = VISUAL_FIXTURES[$<HTMLSelectElement>("visual-game").value] ?? [];
  const select = $<HTMLSelectElement>("visual-fixture");
  const current = select.value;
  select.replaceChildren(...fixtures.map(name => new Option(name, name)));
  if (fixtures.includes(current)) select.value = current;
}
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function visualDownload(path: string, timeoutMs: number): Promise<Response> {
  const response = await fetch(`/api/agent${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const data = await response.json().catch(() => ({} as { error?: string }));
    throw new Error(typeof data.error === "string" ? data.error : `HTTP_${response.status}`);
  }
  return response;
}
function syncVisualFrame(run: VisualRunSnapshot) {
  const image = $<HTMLImageElement>("visual-frame");
  const meta = $("visual-frame-meta");
  if (!run.latestFrame) {
    if (run.state === "running") meta.textContent = "等待首帧截图…";
    return;
  }
  const frame = run.latestFrame;
  meta.textContent = `${frame.id} · ${frame.width}×${frame.height} · 采样 ${frame.capturedAtMs} ms`;
  const key = `${run.id}:${frame.sha256}`;
  if (key === visualFrameKey) return;
  visualFrameKey = key;
  image.hidden = false;
  image.src = `/api/agent/visual-runs/${run.id}/latest-frame?sha256=${frame.sha256}`;
}
function renderVisual(run: VisualRunSnapshot | null) {
  const panel = $("pure-visual");
  const state = run?.state ?? "idle";
  panel.dataset.state = state;
  panel.dataset.status = run?.status ?? "";
  panel.dataset.actions = String(run?.actions ?? 0);
  const stateLabels: Record<string, string> = {
    idle: "尚未启动", running: "运行中", completed: "已完成", cancelled: "已取消", failed: "失败",
  };
  const labels = [stateLabels[state] ?? state];
  if (run) {
    labels.push(run.status ?? "等待判定");
    if (state === "running") labels.push(`阶段 ${run.phase}`);
    if (state === "failed" && !run.providerFallback) labels.push("未回退基线");
  }
  $("visual-status").textContent = labels.join(" · ");
  $("visual-cancel").toggleAttribute("disabled", !run || state !== "running");
  $("visual-run-report").toggleAttribute("disabled", !run?.reportAvailable);
  $("visual-run-evidence").toggleAttribute("disabled", !run?.evidenceAvailable);
  $("visual-start").toggleAttribute("disabled", state === "running");
  if (!run) return;
  syncVisualFrame(run);
  const signature = JSON.stringify([run.id, run.phase, run.state, run.status, run.reason,
    run.reading, run.plan, run.authorizedAction, run.oracleChecks,
    run.actions, run.attempts, run.illegalActions, run.modelCalls]);
  if (signature === visualSignature) return;
  visualSignature = signature;
  const rows: [string, string][] = [
    ["运行 ID", run.id],
    ["游戏 / 场景 / 种子", `${run.request.gameId} / ${run.request.fixture} / seed ${run.request.seed}`],
    ["规划器", run.request.arm === "baseline" ? "规则规划器（非 AI）" : "视觉模型 VLM"],
    ["状态", `${run.state} · ${run.phase}`],
    ["判定", run.status ?? "待判定"],
    ["原因", run.reason ?? "无"],
    ["动作 / 尝试", `${run.actions ?? 0} / ${run.attempts ?? 0}`],
    ["违规动作", String(run.illegalActions ?? 0)],
    ["模型调用", run.modelCalls === null ? "—" : `${run.modelCalls} 次${run.request.arm === "baseline" ? " · 基线无模型" : ""}`],
    ["回退基线", run.providerFallback ? "已回退" : "不回退（providerFallback=false）"],
    ["耗时", `${run.elapsedMs} ms`],
    ["错误", run.errorCode ?? "无"],
  ];
  const summary = $("visual-summary");
  summary.replaceChildren();
  for (const [name, value] of rows) {
    const dt = document.createElement("dt"); dt.textContent = name;
    const dd = document.createElement("dd"); dd.textContent = value;
    summary.append(dt, dd);
  }
  $("visual-reading").textContent = run.reading ? JSON.stringify(run.reading, null, 2) : "尚无屏幕感知";
  $("visual-plan").textContent = run.plan || run.authorizedAction
    ? JSON.stringify({ planned: run.plan, authorized: run.authorizedAction }, null, 2)
    : "尚无规划";
  const oracle = $("visual-oracle");
  oracle.replaceChildren();
  if (!run.oracleChecks?.length) {
    const li = document.createElement("li");
    li.textContent = "尚无判定结果";
    oracle.append(li);
    return;
  }
  for (const check of run.oracleChecks) {
    const li = document.createElement("li");
    li.dataset.checkStatus = check.status;
    li.textContent = `${check.id} · ${check.status} — ${check.detail}`;
    oracle.append(li);
  }
}
async function pollVisual(): Promise<void> {
  if (!visualSelected || visualPollBusy) return;
  visualPollBusy = true;
  try {
    const run = await request<VisualRunSnapshot>(`/visual-runs/${visualSelected}`);
    renderVisual(run);
    visualPollErrorShown = false;
  } catch (error) {
    if (!visualPollErrorShown) {
      visualPollErrorShown = true;
      visualMessage(`纯视觉状态读取失败：${error instanceof Error ? error.message : "FAILED"}`, "error");
    }
  } finally { visualPollBusy = false; }
}
$("visual-game").addEventListener("change", syncVisualFixtures);
$("visual-start").addEventListener("click", async () => {
  $("visual-start").setAttribute("disabled", "");
  $("visual-message").hidden = true;
  try {
    const seed = Number($<HTMLInputElement>("visual-seed").value);
    if (!Number.isSafeInteger(seed) || seed < 1 || seed > 9999) throw new Error("SEED_INVALID: 种子必须是 1..9999 的整数");
    const run = await request<VisualRunSnapshot>("/visual-runs", {
      gameId: $<HTMLSelectElement>("visual-game").value,
      fixture: $<HTMLSelectElement>("visual-fixture").value,
      seed,
      arm: $<HTMLSelectElement>("visual-arm").value,
    });
    visualSelected = run.id;
    visualSignature = "";
    visualFrameKey = "";
    const image = $<HTMLImageElement>("visual-frame");
    image.hidden = true;
    image.removeAttribute("src");
    $("visual-frame-meta").textContent = "等待首帧截图…";
    renderVisual(run);
    visualMessage(`已启动 ${run.id}：真实浏览器截图驱动，不使用 DOM 或游戏接口。`);
    await pollVisual();
  } catch (error) {
    visualMessage(`纯视觉任务未启动：${error instanceof Error ? error.message : "FAILED"}；没有回退到规则基线。`, "error");
    $("visual-start").removeAttribute("disabled");
  }
});
$("visual-cancel").addEventListener("click", async () => {
  if (!visualSelected) return;
  try {
    await request(`/visual-runs/${visualSelected}/cancel`, {});
    await pollVisual();
  } catch (error) {
    visualMessage(`取消请求失败，任务状态未知：${error instanceof Error ? error.message : "FAILED"}`, "error");
  }
});
$("visual-run-report").addEventListener("click", async () => {
  if (!visualSelected) return;
  try {
    const response = await visualDownload(`/visual-runs/${visualSelected}/report`, 15000);
    const report = await response.json();
    saveBlob(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }), `visual-${visualSelected}-report.json`);
    visualMessage("运行报告已下载（JSON，含 Oracle 判定依据；判定不进入规划器输入）。");
  } catch (error) {
    visualMessage(`报告未就绪或读取失败：${error instanceof Error ? error.message : "FAILED"}`, "error");
  }
});
$("visual-run-evidence").addEventListener("click", async () => {
  if (!visualSelected) return;
  try {
    const response = await visualDownload(`/visual-runs/${visualSelected}/evidence`, 60000);
    const blob = await response.blob();
    if (!blob.size) throw new Error("EVIDENCE_EMPTY");
    saveBlob(blob, `visual-${visualSelected}-evidence.zip`);
    visualMessage("可信证据 ZIP 已下载（逐文件 SHA-256 已校验）。");
  } catch (error) {
    visualMessage(`证据 ZIP 未就绪或校验失败：${error instanceof Error ? error.message : "FAILED"}`, "error");
  }
});
void (async () => {
  syncVisualFixtures();
  renderVisual(null);
  try {
    const capabilities = await request<{ textConfigured: boolean; visionConfigured: boolean }>("/capabilities");
    $("connection").textContent = capabilities.textConfigured ? "文本模型已配置 · 未验证效果" : "文本模型未配置";
    $("vision-status").textContent = capabilities.visionConfigured ? "VLM 已配置 · 未验证效果" : "VLM 未配置";
    const cases = await request<string[]>("/visual-inputs");
    for (const id of cases) { const option = document.createElement("option"); option.value = id; option.textContent = id; $("visual-case").append(option); }
  } catch { message("本地任务 API 不可用；请使用开发服务器，不是直接打开静态构建。", "error"); }
  await refresh();
})();
const interval = setInterval(() => { if (document.visibilityState === "visible") { void refresh(); void pollVisual(); } }, 1000);
window.addEventListener("pagehide", () => clearInterval(interval));
