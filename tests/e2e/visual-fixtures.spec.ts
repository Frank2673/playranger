import { expect, test } from "@playwright/test";

const path = "/examples/web-onboarding/signal-sort.html";

test("Signal Sort normal completes three rounds and repeat submit adds no score", async ({ page }) => {
  await page.goto(`${path}?visual=1&scenario=normal&seed=7`);
  await expect(page.locator("#visual")).toBeVisible();
  await expect(page.getByText(/normal|duplicate|defective/i)).toHaveCount(0);

  for (let round = 1; round <= 3; round++) {
    await expect(page.locator("#visual-round")).toHaveAttribute("data-value", String(round));
    const signal = await page.locator("#visual-signal").getAttribute("data-value");
    await page.locator(signal === "red" ? "#visual-red" : "#visual-blue").click();
    await page.locator("#visual-submit").click();
    await expect(page.locator("#visual-score")).toHaveAttribute("data-value", String(round));
    await expect(page.locator("#visual-status")).toHaveAttribute("data-resolved", "true");
    await page.locator("#visual-submit").click();
    if (round < 3) await expect(page.locator("#visual-round")).toHaveAttribute("data-value", String(round + 1));
  }

  await expect(page.locator("#visual-score")).toHaveAttribute("data-value", "3");
  await expect(page.locator("#visual-status")).toHaveAttribute("data-terminal", "true");
});

test("Signal Sort duplicate-submit adds a visible repeated reward", async ({ page }) => {
  await page.goto(`${path}?visual=1&scenario=duplicate-submit&seed=7`);
  const signal = await page.locator("#visual-signal").getAttribute("data-value");
  await page.locator(signal === "red" ? "#visual-red" : "#visual-blue").click();
  await page.locator("#visual-submit").click();
  await expect(page.locator("#visual-score")).toHaveAttribute("data-value", "1");
  await page.locator("#visual-submit").click();
  await expect(page.locator("#visual-score")).toHaveAttribute("data-value", "2");
  await expect(page.locator("#visual-round")).toHaveAttribute("data-value", "2");
  await expect(page.getByText(/normal|duplicate|defective/i)).toHaveCount(0);
});

test("Signal Sort wrong or missing choice does not advance the round", async ({ page }) => {
  await page.goto(`${path}?visual=1&scenario=normal&seed=7`);
  await page.locator("#visual-submit").click();
  await expect(page.locator("#visual-round")).toHaveAttribute("data-value", "1");
  await expect(page.locator("#visual-score")).toHaveAttribute("data-value", "0");
  const signal = await page.locator("#visual-signal").getAttribute("data-value");
  await page.locator(signal === "red" ? "#visual-blue" : "#visual-red").click();
  await page.locator("#visual-submit").click();
  await expect(page.locator("#visual-round")).toHaveAttribute("data-value", "1");
  await expect(page.locator("#visual-score")).toHaveAttribute("data-value", "0");
  await expect(page.locator("#visual-status")).toHaveAttribute("data-resolved", "false");
});
