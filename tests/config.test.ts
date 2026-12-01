import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { resolveConfig } from "vite";
import { configPath, loadConfig } from "../packages/runner/src/config.ts";

const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-config-"));

describe("开发服务器运行产物隔离", () => {
  test("Vite 不递归监听会话、测试与报告目录", async () => {
    const root = fileURLToPath(new URL("../", import.meta.url));
    const config = await resolveConfig({ root, configFile: join(root, "vite.config.ts") }, "serve");
    expect(config.server.watch?.ignored).toEqual(expect.arrayContaining([
      "**/runs/**", "**/test-results/**", "**/playwright-report/**",
    ]));
  });
});

describe("本地配置 .playrangerrc.json（11-18）", () => {
  test("没有配置文件时返回空配置且 path=null", async () => {
    const root = await tempRoot();
    const loaded = loadConfig(root);
    expect(loaded.path).toBeNull();
    expect(loaded.config).toEqual({});
    expect(configPath(root).endsWith(".playrangerrc.json")).toBe(true);
  });

  test("读取合法配置（game / scenario / provider / budgets）", async () => {
    const root = await tempRoot();
    await writeFile(join(root, ".playrangerrc.json"), JSON.stringify({
      game: "grid-maze", scenario: "normal", provider: "baseline",
      budgets: { maxActions: 12, maxMs: 30000 },
    }));
    const loaded = loadConfig(root);
    expect(loaded.path).not.toBeNull();
    expect(loaded.config.game).toBe("grid-maze");
    expect(loaded.config.budgets?.maxActions).toBe(12);
  });

  test("非法 JSON 报 INVALID_CONFIG_JSON，不静默回落", async () => {
    const root = await tempRoot();
    await writeFile(join(root, ".playrangerrc.json"), "{ not json");
    expect(() => loadConfig(root)).toThrow("INVALID_CONFIG_JSON");
  });

  test("未知字段或越界预算报 INVALID_CONFIG", async () => {
    const root = await tempRoot();
    await writeFile(join(root, ".playrangerrc.json"), JSON.stringify({ gam: "typo" }));
    expect(() => loadConfig(root)).toThrow("INVALID_CONFIG");
    await writeFile(join(root, ".playrangerrc.json"), JSON.stringify({ budgets: { maxActions: 0 } }));
    expect(() => loadConfig(root)).toThrow("INVALID_CONFIG");
    await writeFile(join(root, ".playrangerrc.json"), JSON.stringify({ scenario: "unknown" }));
    expect(() => loadConfig(root)).toThrow("INVALID_CONFIG");
  });

  test("PLAYRANGER_CONFIG 可指向任意文件", async () => {
    const root = await tempRoot();
    const elsewhere = join(root, "custom", "pr.json");
    await mkdir(join(root, "custom"));
    await writeFile(elsewhere, JSON.stringify({ game: "grid-fixture" }));
    process.env.PLAYRANGER_CONFIG = elsewhere;
    try {
      const loaded = loadConfig(root);
      expect(loaded.path).toBe(elsewhere);
      expect(loaded.config.game).toBe("grid-fixture");
    } finally {
      delete process.env.PLAYRANGER_CONFIG;
    }
  });
});
