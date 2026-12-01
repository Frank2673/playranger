import { describe, expect, test } from "vitest";
import { StructureRulesSchema, structuralFindings } from "../packages/runner/src/structure.ts";

const rules = (overrides: Record<string, unknown> = {}) => StructureRulesSchema.parse({
  version: "0.1", ...overrides,
});

const state = {
  level: "L6",
  player: { x: 0, y: 1.6, z: 45 },
  tokens: [{ station: 0 }, { station: 1 }, { station: 2 }],
  gate: { pattern: "A[BC]{2}", sequenceValid: true, failCount: 0 },
};

describe("状态级结构断言（T2.4 / D23）", () => {
  test("全部满足时无判定", () => {
    const findings = structuralFindings(state, rules({
      requirePaths: ["player", "gate.pattern"],
      minArrayLength: [{ path: "tokens", min: 3 }],
      requireValues: [{ path: "tokens.station", values: [0, 1, 2] }],
      numericRanges: [{ path: "player.z", min: 0, max: 60 }],
    }));
    expect(findings).toEqual([]);
  });

  test("缺字段 / 不是数组 / 数组过短", () => {
    const findings = structuralFindings(state, rules({
      requirePaths: ["gate.missing"],
      minArrayLength: [{ path: "tokens", min: 6 }, { path: "gate", min: 1 }],
    }));
    expect(findings.map(item => item.code).sort()).toEqual(["ARRAY_TOO_SHORT", "MISSING_PATH", "PATH_NOT_ARRAY"]);
  });

  test("离散取值缺失 → medium", () => {
    const findings = structuralFindings(state, rules({
      requireValues: [{ path: "tokens.station", values: [0, 1, 2, 9] }],
    }));
    expect(findings[0]?.code).toBe("VALUE_MISSING");
    expect(findings[0]?.severity).toBe("medium");
    expect(findings[0]?.message).toContain("9");
  });

  test("数值越界 → high；非数字 → 缺字段", () => {
    const out = structuralFindings(state, rules({
      numericRanges: [{ path: "player.z", min: 0, max: 10 }, { path: "level", min: 0, max: 1 }],
    }));
    expect(out.map(item => item.code).sort()).toEqual(["MISSING_PATH", "NUMBER_OUT_OF_RANGE"]);
  });

  test("NaN / Infinity 被扫出来（含嵌套与数组）", () => {
    const broken = { ...state, player: { x: Number.NaN, y: 1, z: Number.POSITIVE_INFINITY } };
    const findings = structuralFindings(broken, rules({}));
    expect(findings.filter(item => item.code === "NON_FINITE_NUMBER")).toHaveLength(2);
  });

  test("规则包拒绝未知字段（不静默忽略）", () => {
    expect(() => StructureRulesSchema.parse({ version: "0.1", unknownRule: true })).toThrow();
  });
});
