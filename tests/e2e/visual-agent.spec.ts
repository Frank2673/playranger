import { expect, test } from "@playwright/test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runVisualAgentCommand } from "../../packages/runner/src/visual-agent/command.ts";

const TASK = "拿到钥匙并验证宝箱只发一次奖励";
const URL = process.env.PLAYRANGER_TEST_URL ?? "http://127.0.0.1:4317";

for (const fixture of ["normal", "duplicate-reward", "blocked-route"] as const) {
  test(`visual-agent verifies ${fixture} through screenshots and durable evidence`, async () => {
    test.setTimeout(90_000);
    const root = await mkdtemp(join(tmpdir(), "playranger-visual-e2e-"));
    try {
      const result = await runVisualAgentCommand([
        "visual-agent", "--task", TASK, "--fixture", fixture,
        "--target", "browser", "--url", URL, "--output", "runs/visual-agent-e2e",
      ], root);
      const expected = fixture === "normal"
        ? { status: "PASS", exitCode: 0 }
        : fixture === "duplicate-reward"
          ? { status: "FAIL", exitCode: 1 }
          : { status: "INCONCLUSIVE", exitCode: 2 };
      expect(result.report.status, `${result.report.reason}\n${JSON.stringify(result.readings.map(reading => ({ ready: reading.ready, fixture: reading.fixture, player: reading.player, tick: reading.tick, coins: reading.coins, hasKey: reading.hasKey, anomalies: reading.anomalies })))}`).toBe(expected.status);
      expect(result.exitCode).toBe(expected.exitCode);
      expect(result.pageErrors).toEqual([]);
      if (fixture === "duplicate-reward") expect(result.report.reason).toContain("REWARD_REPEATED");
      if (fixture === "blocked-route") {
        expect(result.report.actions).toBe(0);
        expect(result.report.reason).toContain("BLOCKED_ROUTE");
      }

      const report = JSON.parse(await readFile(join(result.directory, "report.json"), "utf8"));
      const manifest = JSON.parse(await readFile(join(result.directory, "manifest.json"), "utf8"));
      const actionText = await readFile(join(result.directory, "actions.jsonl"), "utf8");
      const actions = actionText.trim() ? actionText.trim().split("\n").map(line => JSON.parse(line)) : [];
      const frames = await readdir(join(result.directory, "frames"));
      expect(report).toEqual(result.report);
      expect(frames).toHaveLength(result.readings.length);
      expect(new Set(result.readings.map(reading => reading.frameId)).size).toBe(result.readings.length);
      expect(manifest.frameCount).toBe(result.readings.length);
      expect(manifest.frames).toHaveLength(result.readings.length);
      expect(manifest.framesTruncated).toBe(false);
      expect(manifest.actionCount).toBe(report.actions);
      expect(actions).toHaveLength(report.actions);
      expect(new Set(actions.map(action => action.sequence)).size).toBe(actions.length);
      expect(await readFile(join(result.directory, "report.md"), "utf8")).toContain("# Visual Run Report");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
