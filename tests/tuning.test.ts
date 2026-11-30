import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runTuning, tuningModes } from "../packages/runner/src/tuning.ts";
import { tuningPolicies } from "../packages/runner/src/policies.ts";

const tempRoot = () => mkdtemp(join(tmpdir(), "playranger-tune-"));

describe("离线调参 harness（2026-11-12）", () => {
  test("同一 seed 产出同一张表（确定性）", async () => {
    const root = await tempRoot();
    const first = await runTuning(root, { seed: 7 });
    const second = await runTuning(root, { seed: 7 });
    expect(second.rows).toEqual(first.rows);
    expect(first.directory).not.toBe(second.directory);
  });

  test("行数 = 策略 × 恢复配置 × 场景", async () => {
    const root = await tempRoot();
    const result = await runTuning(root, { seed: 1 });
    expect(result.rows).toHaveLength(tuningPolicies.length * tuningModes.length * 2);
  });

  test("协议错误在无恢复时是环境失败，开启 L1 后被重试", async () => {
    const root = await tempRoot();
    const none = await runTuning(root, { seed: 3, policies: ["protocol-slip"], modes: ["none"] });
    expect(none.rows[0]!.status).toBe("ENVIRONMENT_FAILURE");
    expect(none.rows[0]!.l1).toBe(0);

    const withL1 = await runTuning(root, { seed: 3, policies: ["protocol-slip"], modes: ["L1"] });
    expect(withL1.rows[0]!.l1).toBe(1);
    expect(withL1.rows[0]!.status).not.toBe("ENVIRONMENT_FAILURE");
  });

  test("主动撞墙两次触发 L2 路径反馈", async () => {
    const root = await tempRoot();
    const result = await runTuning(root, {
      seed: 5, policies: ["wall-bump"], modes: ["L1-L2"], scenarios: ["duplicate-reward"],
    });
    expect(result.rows[0]!.l2).toBe(1);
    expect(result.rows[0]!.discovered).toBe(true);
    expect(result.rows[0]!.reproduced).toBe(true);
  });

  test("基线在预置缺陷场景上发现并被回放复现", async () => {
    const root = await tempRoot();
    const result = await runTuning(root, {
      seed: 9, policies: ["baseline"], modes: ["none"], scenarios: ["duplicate-reward"],
    });
    expect(result.rows[0]!.discovered).toBe(true);
    expect(result.rows[0]!.reproduced).toBe(true);
    expect(result.rows[0]!.violations).toBeGreaterThan(0);
  });
});
