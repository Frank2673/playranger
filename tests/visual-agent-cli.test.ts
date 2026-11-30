import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = join(root, "packages", "runner", "src", "cli.ts");
const task = "拿到钥匙并验证宝箱只发一次奖励";

function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, PLAYRANGER_NO_UTF8: "1", ...env },
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("visual-agent CLI", () => {
  test("invalid command arguments use exit code 3 without a stack", () => {
    const result = run(["visual-agent", "--target", "browser", "--url", "http://127.0.0.1:4317"]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("TASK_REQUIRED");
    expect(result.stderr).toContain("下一步：");
    expect(result.stderr).not.toMatch(/\n\s+at\s/);
  });

  test("missing model configuration is rejected before browser launch", () => {
    const result = run([
      "visual-agent", "--task", task, "--target", "browser", "--url", "http://127.0.0.1:4317",
      "--provider", "model", "--output", "runs/_visual-agent-cli-missing-model",
    ], { PLAYRANGER_MODEL_URL: "", PLAYRANGER_MODEL: "" });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("MODEL_NOT_CONFIGURED");
    expect(result.stderr).not.toMatch(/\n\s+at\s/);
  });

  test("help documents the screenshot-only command and exit codes", () => {
    const result = run(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("visual-agent");
    expect(result.stdout).toContain("screenshot-only");
    expect(result.stdout).toContain("0/1/2/3");
  });
});
