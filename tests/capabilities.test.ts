import { describe, expect, test } from "vitest";
import { BuildInfoSchema, CapabilitiesSchema } from "../packages/protocol/src/index.ts";

describe("capability declaration", () => {
  test("accepts an honest bounded capability declaration", () => {
    const parsed = CapabilitiesSchema.parse({
      playable: true,
      observable: true,
      deterministicReplay: true,
      parameterizable: false,
      repairable: "bounded-recipe",
      platforms: ["webgl"],
      notes: "grid fixture only",
    });
    expect(parsed.repairable).toBe("bounded-recipe");
    expect(parsed.parameterizable).toBe(false);
  });

  test("rejects a build without a full sha256 build hash", () => {
    expect(() => BuildInfoSchema.parse({
      protocolVersion: "0.2",
      engine: "Tuanjie",
      engineVersion: "2022.3.62t16",
      gameId: "regexrealm",
      commit: "5b91b0a",
      buildHash: "abc",
      platform: "webgl",
      resolution: { width: 1280, height: 720 },
      locale: "zh-CN",
      input: "keyboard-mouse",
      createdAt: "2026-11-08T00:00:00Z",
    })).toThrow();
  });

  test("accepts a complete build record", () => {
    const parsed = BuildInfoSchema.parse({
      protocolVersion: "0.2",
      engine: "Tuanjie",
      engineVersion: "2022.3.62t16",
      gameId: "regexrealm",
      commit: "5b91b0a",
      buildHash: "a".repeat(64),
      platform: "webgl",
      resolution: { width: 1280, height: 720 },
      locale: "zh-CN",
      input: "keyboard-mouse",
      createdAt: "2026-11-08T00:00:00Z",
    });
    expect(parsed.platform).toBe("webgl");
  });
});
