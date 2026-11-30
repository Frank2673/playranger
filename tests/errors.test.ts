import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { errorHelp, formatError, hintFor } from "../packages/runner/src/errors.ts";

const srcDir = fileURLToPath(new URL("../packages/runner/src/", import.meta.url));

/** 反向收集源码里真实抛出的错误码（含模板前缀），用于防止表与代码漂移。 */
function codesUsedInSource(): string[] {
  const codes = new Set<string>();
  for (const file of readdirSync(srcDir).filter(name => name.endsWith(".ts"))) {
    const text = readFileSync(join(srcDir, file), "utf8");
    for (const match of text.matchAll(/new Error\("([A-Z][A-Z0-9_]{2,})/g)) codes.add(match[1]!);
    for (const match of text.matchAll(/new Error\(`([A-Z][A-Z0-9_]+)/g)) codes.add(match[1]!);
  }
  return [...codes].sort();
}

describe("错误码表（11-20）", () => {
  test("表里每一条都有非空提示", () => {
    for (const [code, hint] of Object.entries(errorHelp)) {
      expect(code, "错误码不能为空").toMatch(/^[A-Z][A-Z0-9_]{2,}$/);
      expect(hint.trim().length, `${code} 缺少提示`).toBeGreaterThan(4);
    }
  });

  test("源码里抛出的每个码都能在表或前缀规则里找到提示", () => {
    const missing = codesUsedInSource().filter(code => hintFor(code) === null);
    expect(missing).toEqual([]);
  });

  test("安全码输出「错误 + 下一步」", () => {
    const lines = formatError(new Error("UNKNOWN_GAME"), false);
    expect(lines[0]).toBe("错误：UNKNOWN_GAME");
    expect(lines[1]).toContain("下一步：");
    expect(lines[1]).toContain("doctor");
  });

  test("非安全消息不外显原文，统一 COMMAND_FAILED", () => {
    const lines = formatError(new Error("server says token=abc123"), false);
    expect(lines[0]).toBe("错误：COMMAND_FAILED");
    expect(lines.join("\n")).not.toContain("abc123");
    expect(lines.some(line => line.startsWith("下一步："))).toBe(true);
  });

  test("--verbose 才追加堆栈", () => {
    const plain = formatError(new Error("INVALID_SCENARIO"), false).join("\n");
    expect(plain).not.toContain("errors.test.ts");
    const verbose = formatError(new Error("INVALID_SCENARIO"), true).join("\n");
    expect(verbose).toContain("errors.test.ts");
  });

  test("HTTP 动态码走前缀提示", () => {
    expect(hintFor("MODEL_HTTP_503")).toContain("preflight");
    expect(hintFor("PREFLIGHT_HTTP_500")).toContain("预检");
    expect(hintFor("SOMETHING_ELSE")).toBeNull();
  });

  test("JSON 解析失败与文件缺失有专用码，且不外显原文", () => {
    const syntax = formatError(new SyntaxError("secret-token-abc"), false);
    expect(syntax[0]).toBe("错误：INVALID_JSON_INPUT");
    expect(syntax.join("\n")).not.toContain("secret-token-abc");
    expect(syntax.some(line => line.startsWith("下一步："))).toBe(true);

    const enoent = Object.assign(new Error("ENOENT: no such file 'x'"), { code: "ENOENT" });
    const missing = formatError(enoent, false);
    expect(missing[0]).toBe("错误：INPUT_NOT_FOUND");
    expect(missing.some(line => line.startsWith("下一步："))).toBe(true);
  });
});
