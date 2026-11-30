import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/browser/*.browser.ts"], testTimeout: 20000, maxWorkers: 1 },
});
