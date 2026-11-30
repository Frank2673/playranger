import { describe, expect, test } from "vitest";
import {
  ContrastInputSchema, contrastRatio, deltaLstar, evaluateContrast, lightness,
} from "../packages/runner/src/contrast.ts";

const input = (pairs: unknown[]) => ContrastInputSchema.parse({ version: "0.1", pairs });

describe("对比度语义（T2.6 / D33）", () => {
  test("撤销：面板 vs 背景 ΔL* 用标准 CIELAB 算，与项目自建门不同刻度", () => {
    const dl = deltaLstar("#202E3E", "#070A10");
    // 标准公式下约 15.7；项目自建门报的是 5.0（公式不同，不可直接对比）
    expect(dl).toBeGreaterThan(10);
    expect(dl).toBeLessThan(25);
    const verdict = evaluateContrast(ContrastInputSchema.parse({
      version: "0.1",
      budgets: { textCr: 4.5, largeTextCr: 3, surfaceDeltaL: 20 },
      pairs: [{ name: "panel/bg", fg: "#202E3E", bg: "#070A10", kind: "surface" }],
    }));
    expect(verdict.findings[0]?.code).toBe("SURFACE_DELTA_LOW");
    expect(verdict.blocking).toBe(true);
  });

  test("机甲深甲 vs 地面同样偏暗（标准刻度下 ~15.4）", () => {
    const dl = deltaLstar("#2E3947", "#14181F");
    expect(dl).toBeGreaterThan(10);
    expect(dl).toBeLessThan(25);
  });

  test("复现项目历史实测：白字压金底 CR ≈ 1.16（远低于 4.5）", () => {
    const cr = contrastRatio("#EAF1FA", "#FFD91A");
    expect(cr).toBeGreaterThan(1);
    expect(cr).toBeLessThan(2);
    const verdict = evaluateContrast(input([
      { name: "white-on-gold", fg: "#EAF1FA", bg: "#FFD91A", kind: "text" },
    ]));
    expect(verdict.findings[0]?.code).toBe("TEXT_CONTRAST_LOW");
  });

  test("黑底白字 CR = 21", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBe(21);
    expect(lightness("#FFFFFF")).toBe(100);
    expect(lightness("#000000")).toBe(0);
  });

  test("大字号门槛 3.0：同一条文案 size 不同结论不同", () => {
    const pair = { name: "btn", fg: "#8899AA", bg: "#223344", kind: "text" as const };
    const normal = evaluateContrast(input([{ ...pair, largeText: false }]));
    const large = evaluateContrast(input([{ ...pair, largeText: true }]));
    expect(normal.pairs[0]?.required).toBe(4.5);
    expect(large.pairs[0]?.required).toBe(3);
  });

  test("合格颜色对不产生判定", () => {
    const verdict = evaluateContrast(input([
      { name: "ink/panel", fg: "#EAF1FA", bg: "#070A10", kind: "text" },
    ]));
    expect(verdict.findings).toEqual([]);
    expect(verdict.blocking).toBe(false);
  });
});
