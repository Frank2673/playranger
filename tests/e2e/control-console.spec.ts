import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

test("Web 控制台启动有证据的规则任务，并可下载原包", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/console.html");
  await expect(page.getByRole("heading", { name: "任务控制台" })).toBeVisible();
  await expect(page.locator("#connection")).toContainText("文本模型未配置");
  await expect(page.locator("#sessions")).not.toHaveText("");
  const previousSessionId = await page.locator("#summary dd").first().count()
    ? await page.locator("#summary dd").first().textContent()
    : null;
  await page.getByRole("button", { name: "启动任务", exact: true }).click();
  await expect(page.locator("#summary dd").first()).toContainText("session-", { timeout: 15000 });
  if (previousSessionId) await expect(page.locator("#summary dd").first()).not.toHaveText(previousSessionId);
  await expect(page.locator("#summary")).toContainText("DEFECT_CONFIRMED", { timeout: 15000 });
  await expect(page.locator("#summary")).toContainText("case-");
  await expect(page.locator("#events")).toContainText("case persisted");
  await page.getByRole("button", { name: "查看测试报告" }).click();
  await expect(page.locator("#test-report")).toContainText("结构化状态，不是视觉观察");
  await expect(page.locator("#test-report")).toContainText("chest.reward.once");
  await expect(page.locator("#test-report")).toContainText("候选改法 A");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载已校验证据" }).click();
  expect((await download).suggestedFilename()).toMatch(/^case-.*\.json$/);
  expect(errors).toEqual([]);
});
test("Web 控制台缺真实模型时明确拒绝，不伪造完成任务", async ({ page }) => {
  await page.goto("/console.html");
  await page.selectOption("#provider", "model");
  await page.getByRole("button", { name: "启动任务", exact: true }).click();
  await expect(page.locator("#message")).toContainText("MODEL_NOT_CONFIGURED");
});
test("控制台可进入纯视觉 Agent 证据页", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/console.html");
  await page.getByRole("link", { name: "纯视觉 Agent 证据" }).click();
  await expect(page).toHaveURL(/\/visual-agent\.html$/);
  await expect(page.getByRole("heading", { name: "纯视觉 Agent：真实浏览器验收" })).toBeVisible();
  await expect(page.locator(".evidence-grid")).toContainText("PASS");
  await expect(page.locator(".evidence-grid")).toContainText("REWARD_REPEATED");
  await expect(page.locator(".evidence-grid")).toContainText("BLOCKED_ROUTE");
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(errors).toEqual([]);
});
test("新控制接口写操作拒绝无 Origin 的本地请求", async ({ request }) => {
  const response = await request.post("/api/agent/sessions", { data: {} });
  expect(response.status()).toBe(403);
  const legacy = await request.post("/api/model", { data: { scenario: "normal" } });
  expect(legacy.status()).toBe(403);
});
test("控制台桌面与手机布局不溢出，截图已保存", async ({ page }) => {
  const directory = process.env.PLAYRANGER_SCREENSHOT_DIR ?? "test-results/screenshots";
  await mkdir(directory, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/console.html");
    await expect(page.locator("#connection")).not.toHaveText("检查服务…");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: join(directory, `console-${width}.png`), fullPage: true });
  }
});
