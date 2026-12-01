import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

test("真实输入、预置缺陷发现、原路径复现与正常对照", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "测试工作台" })).toBeVisible();
  await expect(page.locator("#world canvas")).toBeVisible();
  await page.locator("body").click({ position: { x: 100, y: 90 } });
  await page.keyboard.press("ArrowRight");
  const state = await page.evaluate(() => window.playranger.observe());
  expect(state.player.x).toBe(2);
  expect(state.tick).toBe(1);
  await page.getByRole("button", { name: "运行测试", exact: true }).click();
  await expect(page.locator("#status")).toHaveText("发现违规", { timeout: 20000 });
  await expect(page.locator("#violation-count")).toHaveText("01");
  await page.getByRole("button", { name: "固定动作复现", exact: true }).click();
  await expect(page.locator("#notice")).toContainText("原路径复现成功");
  await page.getByRole("button", { name: "正常构建对照回归", exact: true }).click();
  await expect(page.locator("#notice")).toContainText("0 条违规");
  await page.getByRole("button", { name: "视觉几何检查", exact: true }).click();
  await expect(page.locator("#visual-result")).toContainText("1 个裁切候选");
  await page.getByRole("button", { name: "向左", exact: true }).click();
  expect((await page.evaluate(() => window.playranger.observe())).tick).toBe(5);
  expect(errors).toEqual([]);
});

test("桌面与移动界面无横向溢出，游戏资产有像素", async ({ page }) => {
  const directory = process.env.PLAYRANGER_SCREENSHOT_DIR ?? "test-results/screenshots";
  await mkdir(directory, { recursive: true });
  for (const viewport of [{ width: 1440, height: 1050 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator("#world canvas")).toBeVisible();
    await page.waitForTimeout(800);
    const measurements = await page.evaluate(() => {
      const canvas = document.querySelector("canvas")!;
      const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      let occupied = 0;
      for (let index = 3; index < data.length; index += 4) if (data[index]! > 0) occupied++;
      return { occupied, overflow: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(measurements.occupied).toBeGreaterThan(10000);
    expect(measurements.overflow).toBe(false);
    await page.screenshot({ path: join(directory, `workbench-${viewport.width}.png`), fullPage: true });
  }
});

test("未配置模型时明确失败，不退回假 AI", async ({ page }) => {
  await page.goto("/");
  await page.selectOption("#provider", "model");
  await page.getByRole("button", { name: "运行测试", exact: true }).click();
  await expect(page.locator("#status")).toHaveText("执行失败", { timeout: 10000 });
  await expect(page.locator("#notice")).toContainText("模型未配置或请求失败");
});

test("本地模型 API 拒绝跨站 JSON 请求", async ({ request }) => {
  const response = await request.post("/api/model", {
    headers: { Origin: "https://untrusted.example" }, data: { scenario: "normal" },
  });
  expect(response.status()).toBe(403);
});
