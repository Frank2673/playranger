import { defineConfig } from "@playwright/test";

const existingServer = process.env.PLAYRANGER_TEST_URL;
if (existingServer && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/.test(existingServer)) {
  throw new Error("Expected an explicitly selected local test server");
}
export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  workers: 1,
  use: {
    baseURL: existingServer ?? "http://127.0.0.1:4317", trace: "retain-on-failure",
    channel: process.env.PLAYRANGER_BROWSER_CHANNEL,
  },
  webServer: existingServer ? undefined : {
    command: "npm run dev",
    url: "http://127.0.0.1:4317/apps/grid-game/src/console.ts",
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
