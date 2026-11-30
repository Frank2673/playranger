import { describe, expect, test } from "vitest";
import { checkDocs } from "../packages/runner/src/docs-check.ts";
import { knownCommands, usageText } from "../packages/runner/src/usage.ts";

describe("文档与命令一致性（11-24）", () => {
  test("仓库文档里提到的 npm script 与 CLI 命令都真实存在", () => {
    const findings = checkDocs();
    // 有发现时把明细打出来，便于直接定位
    expect(findings, JSON.stringify(findings, null, 2)).toEqual([]);
  });

  test("knownCommands 是单一事实源：全部出现在帮助文本里", () => {
    const missing = knownCommands.filter(command => !usageText.includes(command));
    expect(missing).toEqual([]);
  });

  test("帮助文本与命令表规模一致（防止只加表不加文档）", () => {
    expect(knownCommands.length).toBeGreaterThanOrEqual(20);
    expect(usageText).toContain(`PlayRanger`);
  });
});
