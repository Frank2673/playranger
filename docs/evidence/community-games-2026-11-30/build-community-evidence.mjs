import { readFile, writeFile } from "node:fs/promises";

const root = "D:/ai_project/Codex workspace/playranger";
const evidenceDir = `${root}/docs/evidence/community-games-2026-11-30`;
const verified = JSON.parse(await readFile(`${evidenceDir}/verified-interactions.json`, "utf8"));
const loaded = JSON.parse(await readFile(`${evidenceDir}/loaded-discovery.json`, "utf8"));
const starRetry = JSON.parse(await readFile(`${evidenceDir}/star-ataxx-retry-discovery.json`, "utf8"));
const initial = JSON.parse(await readFile(`${evidenceDir}/initial-discovery.json`, "utf8"));

const meta = {
  sentinel: {
    name: "试玩哨兵",
    loaded: loaded.targets.find(item => item.id === "sentinel"),
    interface: {
      windowKeys: ["__sentinel"],
      objectKeys: ["runLogic", "runAlive", "runSeedSweep", "buildArtifact", "results", "games"],
      methods: ["runLogic", "runAlive", "runSeedSweep", "buildArtifact"],
      stateLikeProperties: ["results", "games"],
    },
  },
  "star-ataxx": {
    name: "星域棋",
    loaded: starRetry,
    interface: {
      windowKeys: ["__ax"],
      objectKeys: ["play", "state", "setDiff", "undo", "hint", "historyLen", "hintInfo"],
      methods: ["play", "state", "setDiff", "undo", "hint", "historyLen", "hintInfo"],
      stateKeys: ["running", "turn", "movesCount", "diff", "stale", "staleLimit", "endReason", "board", "legal", "my", "ai"],
    },
  },
  "shadow-lantern": {
    name: "影灯谜",
    loaded: loaded.targets.find(item => item.id === "shadow-lantern"),
    interface: {
      windowKeys: ["__yanling"],
      objectKeys: ["state"],
      methods: [],
      statePropertyType: "object",
      stateKeys: ["phase", "seed", "culpritId", "clueIds", "brokenLies", "trust", "askCount"],
      redactedStateValues: ["culpritId"],
    },
  },
};

function gameFrame(item) {
  return item.frames.find(frame => frame.url?.includes(".ms.show/") && !frame.url.includes("g.alicdn.com"));
}

function firstScreen(item) {
  const frame = gameFrame(item);
  return (frame?.elements || []).filter(element => (
    element.bbox && element.bbox.y < 720 && element.bbox.y + element.bbox.height > 0
    && element.bbox.x < 1280 && element.bbox.x + element.bbox.width > 0
  )).map(element => ({
    tag: element.tag,
    text: element.text,
    id: element.id,
    ariaLabel: element.ariaLabel,
    role: element.role,
    bbox: element.bbox,
  }));
}

const targets = verified.targets.map(item => {
  const info = meta[item.id];
  const frame = gameFrame(info.loaded);
  const initialItem = initial.targets.find(entry => entry.id === item.id);
  const mainResponses = item.responses.filter(response => (
    response.url === new URL(item.url).origin + new URL(item.url).pathname
    || response.url === new URL(item.finalUrl).origin + new URL(item.finalUrl).pathname
    || response.url === new URL(item.gameFrameUrl).origin + new URL(item.gameFrameUrl).pathname
  ));
  const gamePath = new URL(item.gameFrameUrl).origin + new URL(item.gameFrameUrl).pathname;
  const gameStatuses = mainResponses.filter(response => response.url === gamePath).map(response => response.status);
  const loadedNavigation = loaded.targets.find(entry => entry.id === item.id);
  return {
    id: item.id,
    name: info.name,
    verification: "已验证",
    requestedUrl: item.url,
    navigation: {
      redirectChain: info.loaded.redirectChain || loadedNavigation?.redirectChain || [],
      requestHttpStatus: (info.loaded.redirectChain || loadedNavigation?.redirectChain || [])[0]?.statuses?.[0] ?? null,
      finalUrl: item.finalUrl,
      finalHttpStatus: item.navigationStatus,
      gameFrameUrl: item.gameFrameUrl,
      gameFrameHttpStatus: gameStatuses.at(-1) ?? null,
      gameFrameHttpStatuses: gameStatuses,
      initialShortWait: {
        result: initialItem?.frames?.[0]?.bodyText === "" ? "包装页空白/加载动画，未见到游戏" : "已见页面内容",
        screenshot: initialItem?.screenshot ?? null,
      },
      retryNotes: item.id === "star-ataxx"
        ? ["首次加载游戏 frame 请求 net::ERR_ABORTED；重试后成功加载。", "ModelScope 包装页存在延迟，不能把 3.5 秒空白快照当作最终失败。"]
        : item.id === "shadow-lantern"
          ? ["入局成功；首次用 button 角色定位“搜查此处”超时，因为该控件不是 button 角色；改用真实文本节点后完成搜证。"]
          : ["包装页约 10 秒后注入游戏 iframe；延长等待后完成测试。"],
    },
    pageTitles: { top: info.loaded.topTitle || item.topTitle, game: item.gameTitle },
    firstScreenElements: firstScreen(info.loaded),
    structuredInterfaces: [{
      frameUrl: item.gameFrameUrl,
      ...info.interface,
      playrangerBridgePresent: false,
      absentKeys: ["playranger", "__game", "observe", "listActions", "step", "replay"],
    }],
    playrangerActualAutomaticControl: false,
    controlAttribution: "本次动作由研究用 Playwright 脚本通过 DOM/canvas 执行；未调用 PlayRanger 自动试玩。",
    actions: item.actions.map((action, index) => ({
      sequence: action.index,
      action: action.action,
      screenshot: action.screenshot,
      capturedAt: action.capturedAt,
      visibleState: action.state.bodyText,
      structuredState: action.state.state,
      statusNodes: action.state.statusNodes,
      changedFromPrevious: index > 0 && (
        action.state.bodyText !== item.actions[index - 1].state.bodyText
        || JSON.stringify(action.state.state) !== JSON.stringify(item.actions[index - 1].state.state)
      ),
    })),
    nestedFrames: item.nestedFrames,
    diagnostics: {
      console: item.console,
      pageErrors: item.pageErrors,
      requestFailures: item.requestFailures,
      httpErrors: item.responses.filter(response => response.status >= 400),
      keyResponses: mainResponses,
    },
    rawEvidencePaths: [
      `${evidenceDir}/verified-interactions.json`,
      `${evidenceDir}/${item.id === "star-ataxx" ? "star-ataxx-retry-discovery.json" : "loaded-discovery.json"}`,
      `${evidenceDir}/initial-discovery.json`,
    ],
  };
});

const output = {
  schemaVersion: 1,
  title: "PlayRanger 社区游戏真实 Chromium 测试证据",
  testDate: "2026-11-30",
  generatedAt: new Date().toISOString(),
  scope: {
    mode: "只读研究/测试；未修改产品源码、未修改外部站点、未登录账号、未读取 cookie/localStorage/凭证、未提交 git。",
    browser: verified.browser,
    driver: verified.driver,
    playwrightPackage: `${root}/node_modules/playwright`,
    chromiumNote: "使用本机已安装的真实 Chromium 159.0.8154.6（headless），不是 DOM 模拟或 curl。",
  },
  playrangerContract: {
    expectedBridge: {
      key: "playranger",
      methods: ["observe", "act", "checkpoint", "restore"],
      observationRequirement: "legalActions 非空",
    },
    codeEvidence: [
      { file: `${root}/packages/protocol/src/bridge.ts`, lines: "9-22", finding: "桥名与 observe/act/checkpoint/restore 契约" },
      { file: `${root}/packages/runner/src/webgl-adapter.ts`, lines: "146-175", finding: "给顶层 URL 加 playranger=1，并只在顶层 page 等待/调用 window.playranger.observe" },
      { file: `${root}/packages/runner/src/external-session.ts`, lines: "112-127", finding: "无桥时 blocked / BRIDGE_NOT_FOUND，不冒充执行" },
      { file: `${root}/packages/protocol/src/index.ts`, lines: "49-62", finding: "Observation 需要 legalActions" },
    ],
    conclusion: "三个目标的游戏 frame 均没有 window.playranger，也没有通用 observe/listActions/step/replay；现有 WebGlAdapter 预期无法直接控制。ModelScope 还把游戏放在跨域 iframe，而当前 adapter 只检查顶层 window。",
  },
  summary: {
    testedTargets: targets.length,
    loadedTargets: targets.length,
    targetsWithVerifiedVisibleStateChange: targets.filter(target => target.actions.some(action => action.changedFromPrevious)).length,
    playrangerControlledTargets: 0,
    overall: "页面加载与真实 DOM/canvas 交互已验证；外部游戏存在自定义结构化接口，但不满足 PlayRanger 现有桥契约。",
  },
  targets,
  limitations: [
    "未运行 PlayRanger CLI/自动试玩，因此 PlayRanger 端到端自动控制未验证；现有代码与桥探测结果均预期为 blocked。",
    "未验证 checkpoint/restore/replay 闭环：三个目标均未暴露对应 PlayRanger 方法。",
    "星域棋首次加载出现 net::ERR_ABORTED，重试成功；稳定性只能算部分验证。",
    "按要求二选一，本次测试 star-ataxx；echo-duet 未测试。",
    "ModelScope 包装页的登录信息接口返回 401，但公开游戏无需登录并成功加载；不能把该 401 当成游戏失败。",
    "控制台中的 Analytics/Permissions Policy/外部统计请求错误已记录，pageerror 均为 0。",
  ],
};

await writeFile(`${root}/docs/community-game-evidence-2026-11-30.json`, JSON.stringify(output, null, 2));
console.log(`${root}/docs/community-game-evidence-2026-11-30.json`);
