import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const RUN_TIMEOUT = 240_000;
const FRAME_TIMEOUT = 90_000;

async function openConsole(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/console.html");
  await expect(page.getByRole("heading", { name: "任务控制台" })).toBeVisible();
  await expect(page.locator("#visual-start")).toBeVisible();
  return errors;
}

async function startRun(
  page: Page,
  options: { game: string; fixture: string; seed: number; arm?: "baseline" | "vlm" },
): Promise<void> {
  await page.selectOption("#visual-game", options.game);
  await page.selectOption("#visual-fixture", options.fixture);
  await page.fill("#visual-seed", String(options.seed));
  await page.selectOption("#visual-arm", options.arm ?? "baseline");
  await page.locator("#visual-start").click();
  await expect(page.locator("#pure-visual")).toHaveAttribute("data-state", "running", { timeout: 15_000 });
}

async function expectLiveFrame(page: Page): Promise<void> {
  await expect.poll(() => page.locator("#visual-frame").evaluate(element => {
    const image = element as HTMLImageElement;
    return !image.hidden && image.complete && image.naturalWidth > 0;
  }), { timeout: FRAME_TIMEOUT }).toBe(true);
  expect(await page.locator("#visual-frame").getAttribute("src"))
    .toMatch(/\/api\/agent\/visual-runs\/[0-9a-f-]{36}\/latest-frame/);
  await expect(page.locator("#visual-frame-meta")).not.toHaveText("");
}

async function expectFinished(page: Page, state: "completed" | "failed" | "cancelled", status: string): Promise<void> {
  const panel = page.locator("#pure-visual");
  await expect(panel).toHaveAttribute("data-state", state, { timeout: RUN_TIMEOUT });
  await expect(panel).toHaveAttribute("data-status", status, { timeout: 15_000 });
  await expect(page.locator("#visual-status")).toContainText(status);
}

async function downloadReport(page: Page): Promise<Record<string, unknown>> {
  const pending = page.waitForEvent("download");
  await page.locator("#visual-run-report").click();
  const download = await pending;
  const path = await download.path();
  expect(path).not.toBeNull();
  expect(download.suggestedFilename()).toMatch(/^visual-.*-report\.json$/);
  return JSON.parse(await readFile(path!, "utf8")) as Record<string, unknown>;
}

async function downloadEvidence(page: Page): Promise<Buffer> {
  const pending = page.waitForEvent("download");
  await page.locator("#visual-run-evidence").click();
  const download = await pending;
  const path = await download.path();
  expect(path).not.toBeNull();
  expect(download.suggestedFilename()).toMatch(/^visual-.*-evidence\.zip$/);
  return readFile(path!);
}

test("纯视觉面板：Grid Lab 正常种子真实截图运行 PASS，报告与证据 ZIP 可下载", async ({ page }) => {
  test.setTimeout(RUN_TIMEOUT);
  const errors = await openConsole(page);
  await expect(page.locator("#visual-fixture option")).toHaveCount(3);
  await startRun(page, { game: "grid-lab", fixture: "normal", seed: 7 });
  await expectLiveFrame(page);
  await expect(page.locator("#visual-reading")).toContainText('"ready": true');
  await expect.poll(() => page.locator("#visual-plan").textContent(), { timeout: FRAME_TIMEOUT })
    .toContain("subgoalId");
  await expectFinished(page, "completed", "PASS");
  await expect(page.locator("#visual-reading")).toContainText("frameId");
  await expect(page.locator("#visual-plan")).toContainText("reason");
  const checks = page.locator("#visual-oracle li");
  await expect(checks).toHaveCount(4);
  expect(await checks.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.checkStatus)))
    .toEqual(["pass", "pass", "pass", "pass"]);
  await expect(page.locator("#visual-oracle")).toContainText("repeat-reward");
  const report = await downloadReport(page);
  expect(report.status).toBe("PASS");
  expect(report.arm).toBe("baseline");
  expect(report.fixture).toBe("normal");
  expect(report.seed).toBe(7);
  const zip = await downloadEvidence(page);
  expect(zip.length).toBeGreaterThan(100);
  expect(zip[0]).toBe(0x50);
  expect(zip[1]).toBe(0x4b);
  expect(errors).toEqual([]);
});

test("纯视觉面板：Signal Sort 第二 Profile 正常运行 PASS 并更新感知与 Oracle", async ({ page }) => {
  test.setTimeout(RUN_TIMEOUT);
  const errors = await openConsole(page);
  await page.selectOption("#visual-game", "signal-sort");
  await expect(page.locator("#visual-fixture option")).toHaveText(["normal", "duplicate-submit"]);
  await startRun(page, { game: "signal-sort", fixture: "normal", seed: 2 });
  await expectLiveFrame(page);
  await expectFinished(page, "completed", "PASS");
  const checks = page.locator("#visual-oracle li");
  await expect.poll(() => checks.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(7);
  expect(await checks.evaluateAll(nodes => nodes.filter(node => (node as HTMLElement).dataset.checkStatus === "fail").length))
    .toBe(0);
  await expect(page.locator("#visual-oracle")).toContainText("round-3-repeat-submit");
  const report = await downloadReport(page);
  expect(report.status).toBe("PASS");
  expect(report.arm).toBe("baseline");
  expect(report.profileVersion).toBe("signal-sort-v1");
  const zip = await downloadEvidence(page);
  expect(zip.length).toBeGreaterThan(100);
  expect(zip[0]).toBe(0x50);
  expect(zip[1]).toBe(0x4b);
  expect(errors).toEqual([]);
});

test("纯视觉面板：两个 Profile 的缺陷场景报出预期 FAIL 代码", async ({ page }) => {
  test.setTimeout(RUN_TIMEOUT * 2);
  const errors = await openConsole(page);
  await startRun(page, { game: "grid-lab", fixture: "duplicate-reward", seed: 3 });
  await expectFinished(page, "completed", "FAIL");
  await expect(page.locator("#visual-oracle")).toContainText("REWARD_REPEATED");
  expect(await page.locator("#visual-oracle [data-check-status='fail']").count()).toBeGreaterThanOrEqual(1);
  const gridReport = await downloadReport(page);
  expect(String(gridReport.reason)).toContain("REWARD_REPEATED");

  await startRun(page, { game: "signal-sort", fixture: "duplicate-submit", seed: 4 });
  await expectFinished(page, "completed", "FAIL");
  await expect(page.locator("#visual-oracle")).toContainText("DUPLICATE_SUBMIT_REWARDED");
  const signalReport = await downloadReport(page);
  expect(String(signalReport.reason)).toContain("DUPLICATE_SUBMIT_REWARDED");
  expect(errors).toEqual([]);
});

test("纯视觉面板：取消运行后状态 cancelled/STOPPED 且不再派发动作", async ({ page }) => {
  test.setTimeout(RUN_TIMEOUT);
  const errors = await openConsole(page);
  await startRun(page, { game: "grid-lab", fixture: "normal", seed: 5 });
  await expectLiveFrame(page);
  await page.locator("#visual-cancel").click();
  await expectFinished(page, "cancelled", "STOPPED");
  const panel = page.locator("#pure-visual");
  const actions = Number(await panel.getAttribute("data-actions"));
  expect(Number.isSafeInteger(actions)).toBe(true);
  await page.waitForTimeout(2_000);
  expect(await panel.getAttribute("data-state")).toBe("cancelled");
  expect(Number(await panel.getAttribute("data-actions"))).toBe(actions);
  await expect(page.locator("#visual-cancel")).toBeDisabled();
  expect(errors).toEqual([]);
});

test("纯视觉面板：模型失败显示 failed/INCONCLUSIVE，不回退基线", async ({ page }) => {
  const id = "4f7f7a48-2e3f-4a1c-9e2d-1c5f5e6a7b8c";
  const view = {
    id,
    state: "failed",
    request: {
      gameId: "signal-sort", fixture: "normal", seed: 9, arm: "vlm",
      maxActions: 24, maxFrames: 200, timeoutMs: 300_000,
    },
    providerFallback: false,
    startedAt: "2026-11-30T00:00:00.000Z",
    endedAt: "2026-11-30T00:00:02.000Z",
    elapsedMs: 2000,
    phase: "failed",
    status: "INCONCLUSIVE",
    reason: "MODEL_PROVIDER_FAILURE: MODEL_PROVIDER_UNAVAILABLE",
    actions: 0,
    attempts: 0,
    illegalActions: 0,
    modelCalls: 0,
    latestFrame: null,
    reading: null,
    plan: null,
    authorizedAction: null,
    oracleChecks: null,
    reportAvailable: false,
    evidenceAvailable: false,
    errorCode: null,
  };
  await page.route("**/api/agent/visual-runs**", async route => {
    const request = route.request();
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/agent/visual-runs") {
      await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify(view) });
      return;
    }
    if (request.method() === "GET" && request.url().includes(id)) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(view) });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"CONTROL_ROUTE_NOT_FOUND"}' });
  });
  const errors = await openConsole(page);
  await page.selectOption("#visual-game", "signal-sort");
  await page.selectOption("#visual-fixture", "normal");
  await page.fill("#visual-seed", "9");
  await page.selectOption("#visual-arm", "vlm");
  await page.locator("#visual-start").click();
  await expectFinished(page, "failed", "INCONCLUSIVE");
  await expect(page.locator("#visual-status")).toContainText("未回退基线");
  await expect(page.locator("#visual-summary")).toContainText("视觉模型 VLM");
  await expect(page.locator("#visual-summary")).toContainText("不回退");
  await expect(page.locator("#visual-arm")).toHaveValue("vlm");
  expect(await page.locator("#visual-run-report").isDisabled()).toBe(true);
  expect(await page.locator("#visual-run-evidence").isDisabled()).toBe(true);
  expect(errors).toEqual([]);
});

test("纯视觉面板桌面与手机布局不溢出，截图已保存", async ({ page }) => {
  const directory = process.env.PLAYRANGER_SCREENSHOT_DIR ?? "test-results/screenshots";
  await mkdir(directory, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const errors = await openConsole(page);
    await expect(page.locator("#pure-visual")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.locator("#pure-visual").screenshot({
      path: join(directory, `visual-console-${width}.png`),
      animations: "disabled",
    });
    expect(errors).toEqual([]);
  }
});
