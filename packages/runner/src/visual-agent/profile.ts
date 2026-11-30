import type {
  SceneReading,
  Subgoal,
  VisualAction,
  VisualFrame,
} from "../../../protocol/src/visual-agent.ts";
import type { RgbaImage } from "./png.ts";
import type { OracleEvaluation } from "./oracle.ts";
import type { VisualPlanner } from "./planner.ts";
import type { VisualRuntimeTarget } from "./runtime.ts";

export type GameId = "grid-lab" | "signal-sort";
export type VisualArm = "baseline" | "vlm";

export interface SeedPlan {
  gameId: GameId;
  profileVersion: string;
  seed: number;
  fixture: string;
  layoutSha256: string;
  layout: unknown;
}

export interface OpenProfileTargetOptions {
  baseUrl: string;
  seedPlan: SeedPlan;
  signal?: AbortSignal;
  browserChannel?: string;
  headed?: boolean;
}

export interface AuthorizedVisualAction {
  action: VisualAction;
  controlId?: string;
}

export interface GameProfile {
  id: GameId;
  version: string;
  title: string;
  task: string;
  fixtures: readonly string[];
  viewport: { width: number; height: number };
  limitations: string[];
  seedPlan(seed: number, fixture: string): SeedPlan;
  openTarget(options: OpenProfileTargetOptions): Promise<VisualRuntimeTarget>;
  readFrame(frame: VisualFrame, image: RgbaImage): SceneReading;
  createSubgoals(): Subgoal[];
  createRulePlanner(): VisualPlanner;
  authorizeAction(action: VisualAction, reading: SceneReading): AuthorizedVisualAction;
  evaluate(readings: SceneReading[], context: SeedPlan): OracleEvaluation;
  describeBranch(reading: SceneReading): string;
}

const profiles = new Map<GameId, GameProfile>();

export function registerGameProfile(profile: GameProfile): void {
  if (profiles.has(profile.id)) throw new Error("GAME_PROFILE_ALREADY_REGISTERED");
  profiles.set(profile.id, profile);
}

export function getGameProfile(id: GameId): GameProfile {
  const profile = profiles.get(id);
  if (!profile) throw new Error("UNKNOWN_GAME_PROFILE");
  return profile;
}

export function listGameProfiles(): readonly GameProfile[] {
  return [...profiles.values()];
}
