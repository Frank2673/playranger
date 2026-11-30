import { describe, expect, test } from "vitest";
import { dossierMarkdown, type DossierInput } from "../packages/runner/src/dossier.ts";
import type { AssertionCandidate } from "../packages/runner/src/derive.ts";
import type { Repro } from "../packages/runner/src/repro.ts";

const repro = (id: string, steps: number): Repro => ({
  id,
  protocolVersion: "0.2",
  createdAt: "2026-11-11T00:00:00.000Z",
  source: { kind: "artifact", ref: "artifact.json" },
  target: { game: "l6", platform: "webgl", url: "http://127.0.0.1:8170/?level=6", buildHash: null, viewport: null },
  timing: { timestepMs: 200, settleMs: 200, prepareMs: 9000, maxSteps: 64 },
  seed: "l6-baseline",
  steps: Array.from({ length: steps }, (_, index) => ({
    index,
    action: { channel: "ui", action: { type: "move_to", target: `T${index}`, actionId: `a${index}` } },
    waitMs: 100,
    stateHash: String(index).repeat(32).slice(0, 32),
    note: null,
  })),
  expected: { outcome: "PASSED", ruleIds: ["l6.sequence_valid"] },
  notes: null,
} as unknown as Repro);

const candidate = (ruleId: string, severity: AssertionCandidate["severity"]): AssertionCandidate => ({
  ruleId,
  severity,
  title: ruleId,
  expression: { kind: "count_lte", eventId: "resource.http-error", max: severity === "blocking" ? 0 : 1 },
  evidence: [{ seq: 0, id: "resource.http-error", repeat: 1 }],
  action: { kind: "review-event", note: "note" },
});

const full: DossierInput = {
  runId: "l6-123",
  artifact: { success: true, trap: true, consoleErrors: 2, pageErrors: 0, p95Ms: 7, softwareRenderer: false },
  repro: repro("repro-aaaaaaaaaaaa", 6),
  minimized: repro("repro-bbbbbbbbbbbb", 4),
  candidates: [candidate("webgl.no_http_errors", "blocking"), candidate("webgl.no_invalid_enums", "advisory")],
};

describe("端到端报告（T2.1 / D10）", () => {
  test("四节齐全，且结论段聚合四类证据", () => {
    const markdown = dossierMarkdown(full);
    for (const section of ["## 结论", "## 证据", "## 限制", "## 未知（未验证）"]) {
      expect(markdown).toContain(section);
    }
    expect(markdown).toContain("1 个阻断 / 1 个提示");
    expect(markdown).toContain("repro-aaaaaaaaaaaa");
    expect(markdown).toContain("较原记录少 2 步");
  });

  test("缺 artifact / repro / candidates 时明确写未提供，不假装完整", () => {
    const markdown = dossierMarkdown({ runId: "l6-empty", artifact: null, repro: null, minimized: null, candidates: null });
    expect(markdown).toContain("未提供 artifact");
    expect(markdown).toContain("复现记录：**未提供**");
    expect(markdown).toContain("候选断言：未提供");
  });

  test("未知段必须非空（不许写成一切正常）", () => {
    const markdown = dossierMarkdown(full);
    const unknown = markdown.split("## 未知（未验证）")[1] ?? "";
    expect(unknown.trim().length).toBeGreaterThan(40);
    expect(unknown).toContain("未验证玩法正确性");
  });

  test("阻断候选进表格，提示候选进列表", () => {
    const markdown = dossierMarkdown(full);
    expect(markdown).toContain("### 阻断候选");
    expect(markdown).toContain("| webgl.no_http_errors |");
    expect(markdown).toContain("### 提示候选");
    expect(markdown).toContain("- webgl.no_invalid_enums");
  });
});
