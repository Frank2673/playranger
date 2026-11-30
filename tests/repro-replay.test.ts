import { describe, expect, test } from "vitest";
import { finalizeRepro, type Repro, type ReproDraft } from "../packages/runner/src/repro.ts";
import { judgeReplay, runReproReplayRecord } from "../packages/runner/src/repro-replay.ts";

const hash = (seed: string) => seed.repeat(32).slice(0, 32);

function reproWith(hashes: (string | null)[], outcome: "PASSED" | "DEFECT_CONFIRMED"): Repro {
  const draft = {
    protocolVersion: "0.2",
    createdAt: "2026-11-11T00:00:00.000Z",
    source: { kind: "artifact", ref: "artifact.json" },
    target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
    timing: { timestepMs: 200, settleMs: 0, prepareMs: 9000, maxSteps: 64 },
    seed: "l6-baseline",
    steps: hashes.map((value, index) => ({
      index,
      action: { channel: "ui", action: { type: "move_to", target: `T${index}`, actionId: `a${index}` } },
      waitMs: 0,
      stateHash: value,
      note: null,
    })),
    expected: { outcome, ruleIds: [] },
    notes: null,
  } as unknown as ReproDraft;
  return finalizeRepro(draft);
}

describe("复现重放判定（T2.1 / D3）", () => {
  test("全部一致 + 期望通过 → same", () => {
    const repro = reproWith([hash("a"), hash("b")], "PASSED");
    const verdict = judgeReplay(repro, [hash("a"), hash("b")]);
    expect(verdict.state).toBe("same");
    expect(verdict.divergenceIndex).toBeNull();
    expect(verdict.matched).toBe(2);
  });

  test("期望通过却出现分叉 → introduced（回归）", () => {
    const repro = reproWith([hash("a"), hash("b"), hash("c")], "PASSED");
    const verdict = judgeReplay(repro, [hash("a"), hash("z"), hash("c")]);
    expect(verdict.state).toBe("introduced");
    expect(verdict.divergenceIndex).toBe(1);
    expect(verdict.matched).toBe(2);
    expect(verdict.detail).toContain("第 2 步");
  });

  test("期望缺陷且全部一致 → notObserved（没重现 ≠ 已修复）", () => {
    const repro = reproWith([hash("a")], "DEFECT_CONFIRMED");
    const verdict = judgeReplay(repro, [hash("a")]);
    expect(verdict.state).toBe("notObserved");
    expect(verdict.detail).toContain("不等于已修复");
  });

  test("期望缺陷且仍分叉 → persistent", () => {
    const repro = reproWith([hash("a"), hash("b")], "DEFECT_CONFIRMED");
    const verdict = judgeReplay(repro, [hash("a"), hash("q")]);
    expect(verdict.state).toBe("persistent");
    expect(verdict.divergenceIndex).toBe(1);
  });

  test("执行步数不足 → insufficient（缺覆盖不能当通过）", () => {
    const repro = reproWith([hash("a"), hash("b"), hash("c")], "PASSED");
    const verdict = judgeReplay(repro, [hash("a")]);
    expect(verdict.state).toBe("insufficient");
    expect(verdict.executed).toBe(1);
    expect(verdict.total).toBe(3);
  });

  test("没有可对账的哈希 → insufficient", () => {
    const repro = reproWith([null, null], "PASSED");
    const verdict = judgeReplay(repro, [hash("a"), hash("b")]);
    expect(verdict.state).toBe("insufficient");
    expect(verdict.detail).toContain("没有任何状态摘要");
  });

  test("录制值为 null 的步骤跳过，不误判为分叉", () => {
    const repro = reproWith([hash("a"), null, hash("c")], "PASSED");
    const verdict = judgeReplay(repro, [hash("a"), hash("whatever"), hash("c")]);
    expect(verdict.state).toBe("same");
    expect(verdict.matched).toBe(2);
  });

  test("G4：步数不足判 insufficient，matched 只是计数不得算作通过", () => {
    const repro = reproWith([hash("a"), hash("b"), hash("c")], "PASSED");
    const verdict = judgeReplay(repro, [hash("a"), hash("b")]);
    expect(verdict.state).toBe("insufficient");
    expect(verdict.matched).toBe(2);
    expect(verdict.state).not.toBe("same");
  });

  test("G3：DEFECT→persistent；改一处后 notObserved 仍不等于已修复；PASSED 分叉→introduced", () => {
    const defect = reproWith([hash("a"), hash("b")], "DEFECT_CONFIRMED");
    expect(judgeReplay(defect, [hash("a"), hash("q")]).state).toBe("persistent");
    const noDivergence = judgeReplay(defect, [hash("a"), hash("b")]);
    expect(noDivergence.state).toBe("notObserved");
    expect(noDivergence.detail).toContain("不等于已修复");
    expect(judgeReplay(reproWith([hash("a"), hash("b")], "PASSED"), [hash("a"), hash("q")]).state).toBe("introduced");
  });

  test("重放入口先做混比护栏：legacy 记录在开浏览器之前就被拒绝", async () => {
    const current = reproWith([hash("a")], "PASSED");
    const { id: _id, ...draftFields } = current;
    const legacy = finalizeRepro({ ...draftFields, protocolVersion: "0.1" } as unknown as ReproDraft);
    await expect(runReproReplayRecord(legacy, process.cwd()))
      .rejects.toThrow("REPRO_LEGACY_SAMPLE_MISMATCH");
  });
});
