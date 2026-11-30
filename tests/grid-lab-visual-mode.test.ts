import { describe, expect, test } from "vitest";
import { parseGridLabVisualMode } from "../apps/grid-game/src/visual-mode.ts";

describe("Grid Lab visual fixture mode", () => {
  test("selects a validated fixture and compact screen-only layout from URL parameters", () => {
    expect(parseGridLabVisualMode("?visual=1&scenario=normal")).toEqual({ compact: true, scenario: "normal" });
    expect(parseGridLabVisualMode("?scenario=blocked-route")).toEqual({ compact: false, scenario: "blocked-route" });
  });

  test("ignores invalid fixtures and does not enable compact mode implicitly", () => {
    expect(parseGridLabVisualMode("?visual=0&scenario=unknown")).toEqual({ compact: false, scenario: null });
    expect(parseGridLabVisualMode("?visual=true&scenario=duplicate-reward")).toEqual({ compact: false, scenario: "duplicate-reward" });
  });
});
