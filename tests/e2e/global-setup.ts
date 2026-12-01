import { chromium, expect } from "@playwright/test";

export default async function globalSetup() {
  const browser = await chromium.launch({ channel: process.env.PLAYRANGER_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({
      baseURL: process.env.PLAYRANGER_TEST_URL ?? "http://127.0.0.1:4317",
    });
    await page.goto("/console.html", { waitUntil: "load", timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "任务控制台" })).toBeVisible({ timeout: 60_000 });
    await page.goto("/?visual=1&scenario=normal", { waitUntil: "load", timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "测试工作台" })).toBeVisible({ timeout: 60_000 });
  } finally {
    await browser.close();
  }
}
