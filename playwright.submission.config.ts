import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

const port = Number(process.env.PLAYRANGER_SUBMISSION_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("SUBMISSION_TEST_PORT_REQUIRED");
export default defineConfig(base, {
  // A fresh Vite server may spend most of the default 30 seconds transforming modules.
  timeout: 60000,
  retries: 0,
  outputDir: process.env.PLAYRANGER_E2E_OUTPUT,
  use: { ...base.use, baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 30000,
  },
});
