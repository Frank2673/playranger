import { describe, expect, test } from "vitest";
import { PseudoInputSchema, evaluatePseudo, pseudoLength, pseudoText } from "../packages/runner/src/pseudo-locale.ts";

const input = (items: unknown[], expansion = 0.35) =>
  PseudoInputSchema.parse({ version: "0.1", expansion, items });

describe("伪本地化溢出预判（T2.6 / D32）", () => {
  test("+35% 长度计算含首尾标记", () => {
    expect(pseudoLength("abcd", 0)).toBe(6);
    expect(pseudoLength("abcd", 0.35)).toBe(8);
    expect(pseudoText("ab")).toHaveLength(pseudoLength("ab"));
  });

  test("按码点计数（中文/emoji 不按 UTF-16 长度）", () => {
    expect(pseudoLength("规则卡", 0)).toBe(5);
    expect(pseudoLength("🎮", 0)).toBe(3);
  });

  test("超过 maxChars 判溢出（high）", () => {
    const verdict = evaluatePseudo(input([
      { key: "rule.l1", text: "收集三枚数据标记后前往终点", maxChars: 18 },
    ]));
    expect(verdict.items[0]?.overflow).toBe(true);
    expect(verdict.findings[0]?.code).toBe("PSEUDO_OVERFLOW");
    expect(verdict.blocking).toBe(true);
  });

  test("不放 maxChars 时只报长度不判溢出", () => {
    const verdict = evaluatePseudo(input([{ key: "free", text: "任意长度都不判" }]));
    expect(verdict.items[0]?.maxChars).toBeNull();
    expect(verdict.findings).toEqual([]);
  });

  test("RTL 只作 medium 提示，不阻塞", () => {
    const verdict = evaluatePseudo(input([{ key: "ar", text: "短", rtl: true }]));
    expect(verdict.findings[0]?.code).toBe("RTL_REVIEW");
    expect(verdict.findings[0]?.severity).toBe("medium");
    expect(verdict.blocking).toBe(false);
  });

  test("宽松上限不误报", () => {
    const verdict = evaluatePseudo(input([{ key: "wide", text: "短", maxChars: 40 }]));
    expect(verdict.items[0]?.overflow).toBe(false);
    expect(verdict.blocking).toBe(false);
  });
});
