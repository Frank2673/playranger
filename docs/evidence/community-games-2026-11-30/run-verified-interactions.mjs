import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const root = "D:/ai_project/Codex workspace/playranger";
const executablePath = "C:/Users/hr173/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe";
const targets = [
  { id: "sentinel", url: "https://wang928596708-ai-game-five.ms.show/sentinel.html" },
  { id: "star-ataxx", url: "https://wang928596708-ai-game-five.ms.show/star-ataxx.html" },
  { id: "shadow-lantern", url: "https://guanggan-yanling.ms.show/" },
];

const browser = await chromium.launch({ headless: true, executablePath });
const report = {
  schemaVersion: 1,
  phase: "verified-interactions",
  startedAt: new Date().toISOString(),
  browser: { type: "chromium", version: browser.version(), headless: true, executablePath, playwrightVersion: "1.65.0" },
  driver: "research-only Playwright DOM/canvas interactions; PlayRanger automatic play was not invoked",
  targets: [],
};

async function waitGame(page) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const frame = page.frames().find(f => f.url().includes(".ms.show/") && !f.url().includes("g.alicdn.com"));
    if (frame) {
      try {
        await frame.waitForLoadState("domcontentloaded", { timeout: 10000 });
        if ((await frame.locator("body").innerText()).length > 0) return frame;
      } catch {}
    }
    await page.waitForTimeout(500);
  }
  throw new Error("GAME_FRAME_NOT_READY_90S");
}

async function snap(frame) {
  return frame.evaluate(() => {
    const limiter = (value, depth = 0) => {
      if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) {
        return typeof value === "string" ? value.slice(0, 8000) : value;
      }
      if (typeof value === "function") return `[Function ${value.name || "anonymous"} arity=${value.length}]`;
      if (depth >= 5) return "[Depth limit]";
      if (Array.isArray(value)) return value.slice(0, 100).map(item => limiter(item, depth + 1));
      if (typeof value === "object") {
        const out = {};
        for (const key of Object.keys(value).slice(0, 100)) {
          try { out[key] = limiter(value[key], depth + 1); } catch { out[key] = "[Inaccessible]"; }
        }
        return out;
      }
      return `[${typeof value}]`;
    };
    const own = Object.getOwnPropertyNames(window);
    const exact = ["__game", "__sentinel", "__ax", "__yanling", "playranger", "observe", "listActions", "step", "replay", "state", "reset"];
    const present = exact.filter(key => own.includes(key));
    const state = {};
    try { if (window.__sentinel) state.sentinelResults = limiter(window.__sentinel.results); }
    catch (error) { state.sentinelError = { name: error.name, message: error.message }; }
    try { if (window.__ax) state.axState = limiter(window.__ax.state()); }
    catch (error) { state.axError = { name: error.name, message: error.message }; }
    try {
      if (window.__yanling) {
        const safe = { ...window.__yanling.state };
        delete safe.culpritId;
        state.yanlingState = limiter(safe);
      }
    } catch (error) { state.yanlingError = { name: error.name, message: error.message }; }
    const statusNodes = {};
    for (const id of ["status", "log", "verdict", "turn", "phase", "ovTitle", "hintText"]) {
      const element = document.getElementById(id);
      if (element) statusNodes[id] = {
        text: element.innerText?.slice(0, 9000) || "",
        hidden: element.hidden || false,
        className: element.className || "",
      };
    }
    return {
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      bodyText: document.body?.innerText?.slice(0, 16000) || "",
      presentInterfaceKeys: present,
      state,
      statusNodes,
    };
  });
}

async function shot(page, path, label, frame) {
  const state = await snap(frame);
  await page.screenshot({ path });
  return { index: label.index, action: label.action, screenshot: path, capturedAt: new Date().toISOString(), state };
}

for (const target of targets) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "zh-CN" });
  const page = await context.newPage();
  const item = {
    ...target,
    startedAt: new Date().toISOString(),
    responses: [],
    console: [],
    pageErrors: [],
    requestFailures: [],
    actions: [],
    nestedFrames: [],
  };
  page.on("response", response => {
    if (item.responses.length < 1500) item.responses.push({
      url: response.url().split("?")[0], status: response.status(), resourceType: response.request().resourceType(),
    });
  });
  page.on("console", message => {
    if (item.console.length < 300) item.console.push({ type: message.type(), text: message.text().slice(0, 1000) });
  });
  page.on("pageerror", error => {
    if (item.pageErrors.length < 100) item.pageErrors.push({ message: error.message, stack: error.stack?.slice(0, 1200) });
  });
  page.on("requestfailed", request => {
    if (item.requestFailures.length < 250) item.requestFailures.push({
      url: request.url().split("?")[0], error: request.failure()?.errorText || "",
    });
  });

  try {
    const response = await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 90000 });
    item.navigationStatus = response?.status() ?? null;
    item.finalUrl = page.url();
    item.topTitle = await page.title();
    const frame = await waitGame(page);
    item.gameFrameUrl = frame.url();
    item.gameTitle = await frame.title();
    await page.waitForTimeout(800);
    item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-07-before-verified.png`, { index: 0, action: "动作前" }, frame));

    if (target.id === "sentinel") {
      await frame.locator("#btnLogic").click();
      await frame.waitForFunction(() => {
        const verdict = document.getElementById("verdict");
        return window.__sentinel?.results?.ataxx || (verdict && !verdict.classList.contains("run") && !verdict.textContent.includes("待命"));
      }, null, { timeout: 90000 });
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-08-logic-complete.png`, {
        index: 1, action: "点击「▶ 跑逻辑断言」（默认选中星域棋），等待断言完成",
      }, frame));
    } else if (target.id === "star-ataxx") {
      await frame.locator("#ovBtn").click();
      await page.waitForTimeout(500);
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-08-started.png`, {
        index: 1, action: "点击「开始对局」",
      }, frame));
      const canvas = frame.locator("#game");
      const box = await canvas.boundingBox();
      if (!box) throw new Error("CANVAS_BBOX_MISSING");
      const cell = box.width / 7;
      await canvas.click({ position: { x: cell * 0.5, y: cell * 0.5 } });
      await page.waitForTimeout(200);
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-09-piece-selected.png`, {
        index: 2,
        action: `canvas 点击己方棋子 (0,0)，坐标 (${Math.round(box.x + cell * 0.5)},${Math.round(box.y + cell * 0.5)})`,
      }, frame));
      await canvas.click({ position: { x: cell * 1.5, y: cell * 0.5 } });
      await page.waitForTimeout(2500);
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-10-move-complete.png`, {
        index: 3,
        action: `canvas 点击相邻空格 (1,0) 执行复制，等待 AI 应手；坐标 (${Math.round(box.x + cell * 1.5)},${Math.round(box.y + cell * 0.5)})`,
      }, frame));
    } else {
      await frame.locator("#btn-start").click();
      await page.waitForTimeout(600);
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-08-started.png`, {
        index: 1, action: "点击「提灯入局」",
      }, frame));
      await frame.getByText("搜查此处", { exact: true }).first().click();
      await page.waitForTimeout(700);
      item.actions.push(await shot(page, `${root}/docs/evidence/community-games-2026-11-30/${target.id}-09-searched.png`, {
        index: 2, action: "点击首个地点「灯铺大堂」的「搜查此处」",
      }, frame));
    }

    for (const nested of page.frames()) {
      if (nested === frame) continue;
      let data;
      try {
        data = await nested.evaluate(() => ({
          url: location.href,
          title: document.title,
          keys: Object.getOwnPropertyNames(window).filter(key => [
            "__game", "__sentinel", "__ax", "__yanling", "playranger", "observe", "listActions", "step", "replay", "state", "reset",
          ].includes(key)),
        }));
      } catch (error) { data = { url: nested.url(), error: error.message }; }
      item.nestedFrames.push(data);
    }
    item.visibleStateChanged = item.actions.some((action, index) => index > 0 && (
      action.state.bodyText !== item.actions[index - 1].state.bodyText
      || JSON.stringify(action.state.state) !== JSON.stringify(item.actions[index - 1].state.state)
    ));
  } catch (error) {
    item.error = { name: error.name, message: error.message };
  }

  item.finishedAt = new Date().toISOString();
  report.targets.push(item);
  await context.close();
  await writeFile(`${root}/docs/evidence/community-games-2026-11-30/verified-interactions.json`, JSON.stringify(report, null, 2));
  const summary = {
    id: target.id,
    status: item.navigationStatus,
    error: item.error,
    changed: item.visibleStateChanged,
    actions: item.actions.map(action => ({
      action: action.action,
      bodyText: action.state.bodyText.slice(0, 1200),
      state: action.state.state,
      status: action.state.statusNodes,
    })),
    nestedFrames: item.nestedFrames,
    pageErrors: item.pageErrors,
    httpErrors: item.responses.filter(response => response.status >= 400),
  };
  console.log(JSON.stringify(summary, null, 2));
}

await browser.close();
