import { VisualActionSchema, type SceneReading, type VisualAction } from "../../../protocol/src/visual-agent.ts";
import { openGridLabScreenTarget } from "./browser-target.ts";
import { GRID_LAB_PROFILE, readGridLabFrame } from "./grid-lab-perception.ts";
import { evaluateRewardOnce } from "./oracle.ts";
import { decomposeTask, GridLabRulePlanner } from "./planner.ts";
import { generateGridLabLayout } from "./seed.ts";
import { registerGameProfile, type AuthorizedVisualAction, type GameProfile, type SeedPlan } from "./profile.ts";

const FIXTURES = ["normal", "duplicate-reward", "blocked-route"] as const;
const CHEST = { x: 6, y: 4 } as const;
const MOVEMENT_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyA", "KeyS", "KeyD"]);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function fixedSeedPlan(seed: number, fixture: string): SeedPlan {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 9999) throw new Error("VISUAL_SEED_INVALID");
  if (!FIXTURES.includes(fixture as never)) throw new Error("VISUAL_FIXTURE_INVALID");
  const layout = generateGridLabLayout(seed, fixture as "normal" | "duplicate-reward" | "blocked-route");
  return {
    gameId: "grid-lab",
    profileVersion: "grid-lab-v1",
    seed,
    fixture,
    layoutSha256: layout.layoutSha256,
    layout,
  };
}

export function authorizeGridLabAction(action: VisualAction, reading: SceneReading): AuthorizedVisualAction {
  const parsed = VisualActionSchema.safeParse(action);
  if (!parsed.success) throw new Error("ILLEGAL_VISUAL_ACTION: invalid action schema");
  if (!reading.ready || reading.confidence < .5) throw new Error("ILLEGAL_VISUAL_ACTION: scene evidence is not ready");
  if (parsed.data.kind === "key") {
    if (!MOVEMENT_KEYS.has(parsed.data.key)) throw new Error("ILLEGAL_VISUAL_ACTION: key is not a Grid Lab movement control");
    return { action: parsed.data };
  }
  if (parsed.data.kind !== "pointer") {
    throw new Error("ILLEGAL_VISUAL_ACTION: Grid Lab accepts movement keys or left pointer clicks");
  }
  const pointer = parsed.data;
  if (pointer.button !== "left") {
    throw new Error("ILLEGAL_VISUAL_ACTION: Grid Lab accepts movement keys or left pointer clicks");
  }
  const candidates = Object.entries(reading.controls)
    .map(([controlId, point]) => ({ controlId, point, distance: Math.hypot(point.x - pointer.x, point.y - pointer.y) }))
    .filter(candidate => candidate.distance <= 36)
    .sort((left, right) => left.distance - right.distance);
  const control = candidates[0];
  if (!control) throw new Error("UNKNOWN_VISUAL_CONTROL: pointer is outside every visible control");
  if (control.controlId === "interact") {
    if (!reading.player) throw new Error("INTERACT_TARGET_NOT_ADJACENT: player position is unknown");
    const chest = reading.landmarks?.chest ?? (reading.fixture === null ? null : CHEST);
    if (!chest) throw new Error("INTERACT_TARGET_NOT_ADJACENT: visible chest position is unknown");
    const distance = Math.abs(reading.player.x - chest.x) + Math.abs(reading.player.y - chest.y);
    if (distance !== 1) throw new Error("INTERACT_TARGET_NOT_ADJACENT: player must be beside the visible chest");
  }
  return {
    action: { ...pointer, x: control.point.x, y: control.point.y },
    controlId: control.controlId,
  };
}

export const GRID_LAB_GAME_PROFILE: GameProfile = {
  id: "grid-lab",
  version: "grid-lab-v1",
  title: "Grid Lab",
  task: "拿到钥匙并验证宝箱只发一次奖励",
  fixtures: FIXTURES,
  viewport: GRID_LAB_PROFILE.viewport,
  limitations: [
    "Grid Lab perception is calibrated for 1440x1050 at DPR 1.",
    "Landmarks and walls are read from calibrated pixels; occluded landmarks remain unknown and prevent movement.",
  ],
  seedPlan: fixedSeedPlan,
  async openTarget(options) {
    const url = new URL(options.baseUrl);
    if (url.protocol !== "http:" || !LOCAL_HOSTS.has(url.hostname)) throw new Error("VISUAL_TARGET_URL_INVALID");
    url.searchParams.set("seed", String(options.seedPlan.seed));
    return openGridLabScreenTarget({
      url: url.toString(),
      fixture: options.seedPlan.fixture as never,
      browserChannel: options.browserChannel,
      headless: !options.headed,
    });
  },
  readFrame: (frame, image) => readGridLabFrame(frame, image, GRID_LAB_PROFILE, { visual: true }),
  createSubgoals: () => decomposeTask("拿到钥匙并验证宝箱只发一次奖励"),
  createRulePlanner: () => new GridLabRulePlanner(),
  authorizeAction: authorizeGridLabAction,
  evaluate: readings => evaluateRewardOnce(readings),
  describeBranch(reading) {
    return `${reading.fixture ?? "unclassified"}:${reading.hasKey ? "key" : "no-key"}:coins-${reading.coins ?? "unknown"}`;
  },
};

registerGameProfile(GRID_LAB_GAME_PROFILE);
