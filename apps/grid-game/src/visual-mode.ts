import type { GameState } from "../../../packages/protocol/src/index.ts";

const fixtures: ReadonlyArray<GameState["scenario"]> = ["normal", "duplicate-reward", "blocked-route"];

export function parseGridLabVisualMode(search: string): { compact: boolean; scenario: GameState["scenario"] | null; seed?: number | null } {
  const params = new URLSearchParams(search);
  const scenario = fixtures.find(value => value === params.get("scenario")) ?? null;
  const parsedSeed = params.has("seed") ? Number(params.get("seed")) : null;
  const result: { compact: boolean; scenario: GameState["scenario"] | null; seed?: number | null } = {
    compact: params.get("visual") === "1", scenario,
  };
  if (params.has("seed")) result.seed = Number.isSafeInteger(parsedSeed) && parsedSeed! >= 1 && parsedSeed! <= 9999 ? parsedSeed : null;
  return result;
}
