import { describe, expect, test } from "vitest";
import {
  createSeededRandom,
  findPath,
  generateGridLabLayout,
  sha256Json,
} from "../packages/runner/src/visual-agent/seed.ts";
import { createInitialState } from "../apps/grid-game/src/game/model.ts";
import { parseGridLabVisualMode } from "../apps/grid-game/src/visual-mode.ts";
import { GRID_LAB_GAME_PROFILE } from "../packages/runner/src/visual-agent/grid-lab-profile.ts";

describe("seeded Grid Lab", () => {
  test("generates deterministic, distinct, solvable layouts for the headline seeds", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const fixture = seed % 2 ? "duplicate-reward" : "normal";
      const layout = generateGridLabLayout(seed, fixture);
      expect(generateGridLabLayout(seed, fixture)).toEqual(layout);
      expect(layout.route.length).toBeLessThanOrEqual(20);
      expect(findPath(layout, layout.player, layout.keyPosition)).not.toBeNull();
      expect(findPath(layout, layout.player, layout.exitPosition)).not.toBeNull();
      expect(layout.layoutSha256).toMatch(/^[a-f0-9]{64}$/);
    }
    const hashes = Array.from({ length: 12 }, (_, index) => generateGridLabLayout(index + 1, "normal").layoutSha256);
    expect(new Set(hashes).size).toBe(12);
    expect(createInitialState("normal", 7)).toEqual(createInitialState("normal", 7));
    expect(createInitialState("normal", 7)).not.toEqual(createInitialState("normal", 8));
  });

  test("keeps normal and defective geometry identical for the same seed", () => {
    const normal = generateGridLabLayout(7, "normal");
    const defective = generateGridLabLayout(7, "duplicate-reward");
    expect({ ...defective, fixture: normal.fixture, layoutSha256: normal.layoutSha256 }).toEqual(normal);
    expect(sha256Json({ b: 2, a: 1 })).toBe(sha256Json({ a: 1, b: 2 }));
  });

  test("blocks a required path deterministically for blocked-route smoke seeds", () => {
    for (let seed = 101; seed <= 103; seed += 1) {
      const layout = generateGridLabLayout(seed, "blocked-route");
      expect(generateGridLabLayout(seed, "blocked-route")).toEqual(layout);
      expect([
        findPath(layout, layout.player, layout.keyPosition),
        findPath(layout, layout.keyPosition, layout.chests[1]!.position),
        findPath(layout, layout.chests[1]!.position, layout.exitPosition),
      ].some(path => path === null)).toBe(true);
    }
  });

  test("uses the generated layout in report-only SeedPlan metadata", () => {
    const layout = generateGridLabLayout(7, "normal");
    expect(GRID_LAB_GAME_PROFILE.seedPlan(7, "normal")).toMatchObject({
      gameId: "grid-lab", seed: 7, fixture: "normal", layout,
    });
    expect(() => GRID_LAB_GAME_PROFILE.seedPlan(0, "normal")).toThrow("VISUAL_SEED_INVALID");
  });

  test("parses only valid URL seeds and preserves legacy calls without a seed", () => {
    expect(parseGridLabVisualMode("?visual=1&scenario=normal&seed=7")).toEqual({ compact: true, scenario: "normal", seed: 7 });
    expect(parseGridLabVisualMode("?visual=1&scenario=normal&seed=0")).toEqual({ compact: true, scenario: "normal", seed: null });
    expect(parseGridLabVisualMode("?visual=1&scenario=normal&seed=abc")).toEqual({ compact: true, scenario: "normal", seed: null });
    expect(createInitialState("normal")).toMatchObject({ player: { x: 1, y: 3 }, keyPosition: { x: 6, y: 2 } });
  });

  test("matches independent SHA-256 known-answer vectors", () => {
    expect(sha256Json("")).toBe("12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126");
    expect(sha256Json("abc")).toBe("6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25");
    expect(sha256Json("hello world")).toBe("9ddefe4435b21d901439e546d54a14a175a3493b9fd8fbf38d9ea6d3cbf70826");
    expect(sha256Json({ b: 2, a: 1 })).toBe("43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777");
  });

  test("uses a reproducible local PRNG", () => {
    const left = createSeededRandom(42);
    const right = createSeededRandom(42);
    expect(Array.from({ length: 8 }, left)).toEqual(Array.from({ length: 8 }, right));
  });
});
