import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { finalizeRepro, reproDigest, reproIdFor, type Repro, type ReproDraft } from "../packages/runner/src/repro.ts";
import { promoteRepro, verifyPromoted, listPromoted } from "../packages/runner/src/promote.ts";

function sampleRepro(): Repro {
  const draft = {
    protocolVersion: "0.2",
    createdAt: "2026-11-11T00:00:00.000Z",
    source: { kind: "artifact", ref: "artifact.json" },
    target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
    timing: { timestepMs: 200, settleMs: 200, prepareMs: 9000, maxSteps: 64 },
    seed: "l6-baseline",
    steps: [0, 1, 2].map(index => ({
      index,
      action: { channel: "ui", action: { type: "move_to", target: `T${index}`, actionId: `a${index}` } },
      waitMs: 120,
      stateHash: String(index).repeat(32).slice(0, 32),
      position: { x: 0, y: 1.6, z: 9 + index },
      note: null,
    })),
    expected: { outcome: "PASSED", ruleIds: ["l6.sequence_valid"] },
    notes: null,
  } as unknown as ReproDraft;
  return finalizeRepro(draft);
}

describe("复现固化（T2.1 / D7）", () => {
  test("同一记录固化两次只存一份（幂等）", async () => {
    const root = await mkdtemp(join(tmpdir(), "promote-"));
    const repro = sampleRepro();
    const source = join(root, "repro.json");
    await writeFile(source, JSON.stringify(repro, null, 2));

    const first = await promoteRepro(source, root);
    expect(first.created).toBe(true);
    expect(first.registryCount).toBe(1);

    const second = await promoteRepro(source, root);
    expect(second.created).toBe(false);
    expect(second.registryCount).toBe(1);
    expect(second.id).toBe(first.id);

    const entries = await listPromoted(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.steps).toBe(3);
  });

  test("校验通过：id 与内容摘要一致", async () => {
    const root = await mkdtemp(join(tmpdir(), "promote-"));
    const repro = sampleRepro();
    const source = join(root, "repro.json");
    await writeFile(source, JSON.stringify(repro, null, 2));
    await promoteRepro(source, root);

    const verification = await verifyPromoted(root);
    expect(verification.ok).toBe(true);
    expect(verification.cases).toBe(1);
    expect(verification.failures).toEqual([]);
    expect(reproIdFor(reproDigest(repro))).toBe(repro.id);
  });

  test("篡改固化文件后校验报错（不允许静默通过）", async () => {
    const root = await mkdtemp(join(tmpdir(), "promote-"));
    const repro = sampleRepro();
    const source = join(root, "repro.json");
    await writeFile(source, JSON.stringify(repro, null, 2));
    const promoted = await promoteRepro(source, root);

    const stored = JSON.parse(await readFile(promoted.directory, "utf8")) as Repro;
    stored.expected.ruleIds = ["tampered.rule"];
    await writeFile(promoted.directory, JSON.stringify(stored, null, 2));

    const verification = await verifyPromoted(root);
    expect(verification.ok).toBe(false);
    expect(verification.failures[0]?.reason).toBe("PROMOTED_ID_MISMATCH");
  });

  test("没有固化库时校验通过且为 0 例", async () => {
    const root = await mkdtemp(join(tmpdir(), "promote-"));
    const verification = await verifyPromoted(root);
    expect(verification.ok).toBe(true);
    expect(verification.cases).toBe(0);
  });
});
