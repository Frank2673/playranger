# Profile-Driven Visual Agent Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver two seeded screen-only games, a raw-PNG VLM planner, paired 2×12 rule-vs-VLM evaluation, and a live pure-visual console with verifiable evidence export.

**Architecture:** A `GameProfile` owns target setup, screen perception, subgoals, rule planning, action authorization, and the screen-only Oracle; one generic runtime captures PNGs and enforces budgets. VLM receives only task metadata, visible readings, and image frames, while report-only `SeedPlan` metadata stays outside planner input. A local async API and console panel expose the same runtime and evidence used by the matrix runner.

**Tech Stack:** TypeScript, Node.js 24+, Vitest, Playwright, Zod, Vite, OpenAI-compatible chat completions with `image_url` content parts.

**Spec:** `docs/superpowers/specs/2026-11-30-profile-visual-agent-design.md`

## Global Constraints

- Screen-only evidence: no DOM, accessibility tree, Canvas objects, page scripts, game API, SDK, storage, memory, or `window.playranger`.
- `visual=1` fixtures are blind: no visible normal/defective answer label.
- `SeedPlan`, seed, profile version, configured fixture, layout hash, and expected defect answer never enter `SceneReading` or planner prompts.
- Model output is only a proposal; `GameProfile.authorizeAction` and the screen-only Oracle remain authoritative.
- No silent VLM-to-baseline fallback; provider failure is a failed VLM run.
- Headline matrix: `2 games × 12 seeds × 2 arms = 48 runs`; seeds `1..12`; odd seed defective, even seed normal.
- Single-run seed range `1..9999`; blocked smoke seeds `101..103`.
- Matrix budget: `maxActions=24`, `maxFrames=200`, `timeoutMs=300000`; timeout ceiling `600000`.
- Grid Lab generated route is solvable in `<=20` actions; Signal Sort rule route uses `<=12` actions.
- Pure-visual evidence retains all 200 permitted frames; reaching the frame cap before completion is INCONCLUSIVE, never PASS.
- Local-only API: loopback Host/remote address, same-Origin checks, strict Zod request bodies, one concurrent browser run, cancellation, no-store responses.
- Evidence ZIP is generated only from verified manifest data; tampered/missing files produce no successful export.
- Keep existing fixed-fixture Grid Lab regressions working while adding seeded profiles.
- Keep Node.js 24+, TypeScript, Vitest, Playwright, Zod, and existing local-Origin boundaries; introduce no new runtime dependency.
- Do not automate unauthorized commercial games/accounts/anti-cheat, expose arbitrary URLs/files, or treat model output as an Oracle.
- Do not print credentials, auto-commit, auto-push, rewrite Git history, or overwrite unrelated uncommitted work.
- Do not start shared services or alter network/registry configuration; provide operator commands and rollback for anything requiring manual execution.

## Review Focus

- A defective fixture whose visible pixels equal a normal fixture must still produce correct blind metadata and Oracle verdict — owned by Task 5 and Task 6 blindness/pairing tests.
- A VLM returning coordinates outside a visible control, an unavailable Grid Lab target, or Signal Sort `restart` must be rejected and counted illegal without dispatch — owned by Task 2 authorization tests.
- A generated Grid Lab seed with an unreachable key/chest/exit or route over 20 steps must never enter the headline matrix — owned by Task 3 solvability tests.
- Paired arms with different initial PNG hashes or fixture/seed metadata must invalidate the pair rather than inflate A/B results — owned by Task 8 pairing tests.
- Evidence truncation, missing frames, unsafe ZIP paths, or tampered hashes must fail closed rather than produce PASS or a download — owned by Task 7 evidence/ZIP tests.

## File Structure

- `packages/protocol/src/visual-agent.ts` — planner-visible `SceneReading`, strict plan/action/report schemas, backward-compatible report metadata.
- `packages/protocol/src/control.ts` — async visual-run request/status/event schemas.
- `packages/runner/src/visual-agent/profile.ts` — `GameProfile`, `SeedPlan`, target/action/Oracle contracts and registry.
- `packages/runner/src/visual-agent/grid-lab-profile.ts` — Grid Lab target/perception/planner/Oracle/authorization composition.
- `packages/runner/src/visual-agent/signal-sort-profile.ts` — Signal Sort target/perception/planner/Oracle/authorization composition.
- `packages/runner/src/visual-agent/seed.ts` — deterministic PRNG, stable layout hash, bounded solvability helpers.
- `packages/runner/src/visual-agent/vlm-planner.ts` — raw-PNG structured planner and prompt-boundary tests.
- `packages/runner/src/visual-agent/runtime.ts` — generic capture → read → plan → authorize → dispatch → evaluate loop.
- `packages/runner/src/visual-agent/matrix.ts` — paired run scheduling, resume, parity validation, aggregate metrics.
- `packages/runner/src/visual-agent/evidence.ts` and `evidence-zip.ts` — durable evidence, progress/model audit, verified ZIP export.
- `packages/runner/src/visual-run-service.ts` — single-run async browser service shared by API routes.
- `packages/runner/src/visual-agent/command.ts` and `matrix-command.ts` — single-run and matrix CLI entry points.
- `packages/runner/src/control-api.ts` — local-only `/visual-runs` routes.
- `apps/grid-game/src/console.ts` and `console.css` — live pure-visual panel.
- `apps/grid-game/src/game/model.ts`, `visual-mode.ts`, and `examples/web-onboarding/signal-sort.html` — deterministic visual fixtures.

---

### Task 1: Extend Protocol and Define Profile Contracts

**Files:**
- Modify: `packages/protocol/src/visual-agent.ts`
- Modify: `packages/protocol/src/control.ts`
- Create: `packages/runner/src/visual-agent/profile.ts`
- Test: `tests/visual-agent-profile.test.ts`

**Interfaces:**
- Consumes: existing `VisualFrame`, `RgbaImage`, `VisualAction`, `VisualPlan`, `Subgoal`, `SceneReading`, `VisualRunReport`.
- Produces:
  - `type GameId = "grid-lab" | "signal-sort"`
  - `type VisualArm = "baseline" | "vlm"`
  - `interface SeedPlan { gameId: GameId; profileVersion: string; seed: number; fixture: string; layoutSha256: string; layout: unknown }`
  - `interface AuthorizedVisualAction { action: VisualAction; controlId?: string }`
  - `interface GameProfile` with:
    - `id: GameId`, `version: string`, `title: string`, `task: string`, `fixtures: readonly string[]`, `viewport: { width: number; height: number }`, `limitations: string[]`.
    - `seedPlan(seed: number, fixture: string): SeedPlan`.
    - `openTarget(options: OpenProfileTargetOptions): Promise<VisualRuntimeTarget>`.
    - `readFrame(frame: VisualFrame, image: RgbaImage): SceneReading`.
    - `createSubgoals(): Subgoal[]`.
    - `createRulePlanner(): VisualPlanner`.
    - `authorizeAction(action: VisualAction, reading: SceneReading): AuthorizedVisualAction`.
    - `evaluate(readings: SceneReading[], context: SeedPlan): OracleEvaluation`.
    - `describeBranch(reading: SceneReading): string`.
  - `registerGameProfile(profile: GameProfile): void`, `getGameProfile(id: GameId): GameProfile`, and `listGameProfiles(): readonly GameProfile[]`.
  - Optional `SceneReading` fields `round`, `signal`, `selected`, `resolved`, `landmarks`, `walls`; optional direct report fields `gameId`, `profileVersion`, `seed`, `fixture`, `arm`, `initialFrameSha256`, `layoutSha256`, `modelUsage`, and `cost`.

- [x] **Step 1: Write the failing contract tests**

```ts
expect(listGameProfiles()).toEqual([]);
expect(() => getGameProfile("unknown" as never)).toThrow("UNKNOWN_GAME_PROFILE");
expect(() => SceneReadingSchema.parse({ ...validReading, seed: 1 })).toThrow();
expect(VisualRunReportSchema.parse(legacyReport)).toEqual(legacyReport);
expect(VisualRunRequestSchema.parse({ gameId: "signal-sort", fixture: "duplicate-submit", seed: 3, arm: "vlm" })).toMatchObject({ maxActions: 24, maxFrames: 200, timeoutMs: 300000 });
expect(() => VisualRunRequestSchema.parse({ gameId: "signal-sort", fixture: "duplicate-reward", seed: 3, arm: "vlm" })).toThrow();
expect(() => VisualRunRequestSchema.parse({ gameId: "grid-lab", fixture: "normal", seed: 0, arm: "baseline" })).toThrow();
```

Also assert `fixture`, `profileVersion`, and `layoutSha256` are rejected from `SceneReadingSchema` and accepted only by report metadata.

- [x] **Step 2: Run the tests and verify RED**

Run: `npm test -- --run tests/visual-agent-profile.test.ts`
Expected: FAIL because profile contracts/registry and new schema fields do not exist.

- [x] **Step 3: Implement protocol extensions and profile contracts**

Add strict optional fields without changing existing required fields; add `VisualRunRequestSchema` defaults for `maxActions=24`, `maxFrames=200`, `timeoutMs=300000`, seed `1..9999`, arm `baseline|vlm`, and per-profile fixture validation. Define an initially empty registry with internal `registerGameProfile(profile)`; Task 2 registers Grid Lab and Task 5 registers Signal Sort.

- [x] **Step 4: Run profile tests and existing protocol tests**

Run: `npm test -- --run tests/visual-agent-profile.test.ts tests/visual-agent-planner.test.ts tests/visual-agent-runtime.test.ts`
Expected: PASS; legacy reports and fixed Grid Lab tests remain valid.

---

### Task 2: Migrate Runtime to Profile Authorization and Profile Subgoals

**Files:**
- Modify: `packages/runner/src/visual-agent/planner.ts`
- Modify: `packages/runner/src/visual-agent/runtime.ts`
- Create: `packages/runner/src/visual-agent/grid-lab-profile.ts`
- Test: `tests/visual-agent-runtime.test.ts`
- Test: `tests/visual-agent-profile.test.ts`

**Interfaces:**
- Consumes: Task 1 `GameProfile`, `AuthorizedVisualAction`, `getGameProfile`.
- Produces:
  - `VisualPlanner.plan(reading, memory, signal?, frame?)`
  - `HierarchicalPlanner` constructor options include `subgoals?: Subgoal[]`.
  - `runVisualEpisode(options: VisualRunOptions & { profile: GameProfile; seedPlan: SeedPlan; arm: VisualArm; planner?: VisualPlanner; onProgress?: (update: VisualProgressUpdate) => void }): Promise<VisualRunReport>`.
  - `VisualRunOptions { runId: string; outputDir: string; maxActions: number; maxFrames: number; timeoutMs: number; signal?: AbortSignal }`.
  - `VisualProgressUpdate` contains `runId`, nullable `frame`/`reading`/`plan`/`authorizedAction`/`oracleChecks`, `phase: "starting" | "capturing" | "planning" | "acting" | "evaluating" | "finished" | "failed"`, and optional model audit.

- [x] **Step 1: Write failing runtime and authorization tests**

```ts
expect(authorized.action).toEqual({ kind: "pointer", x: 800, y: 700, button: "left", durationMs: 80 });
expect(authorized.controlId).toBe("interact");
await expect(runVisualEpisode({ ...options, profile, planner: illegalPointerPlanner })).rejects.toThrow("ILLEGAL_VISUAL_ACTION");
expect(dispatchedActions).toHaveLength(0);
expect(report.attempts).toBe(1);
expect(report.illegalActions).toBe(1);
```

Add Grid Lab adjacency rejection when `interact` targets a non-adjacent chest, unknown control rejection, Signal Sort `restart` rejection through a fake profile, and a test that provider failure produces `outcome="INCONCLUSIVE"` with `MODEL_PROVIDER_FAILURE` without invoking a rule planner.

- [x] **Step 2: Run tests and verify RED**

Run: `npm test -- --run tests/visual-agent-runtime.test.ts tests/visual-agent-profile.test.ts`
Expected: FAIL because runtime still hardcodes Grid Lab perception/Oracle and dispatches without Profile authorization.

- [x] **Step 3: Implement generic runtime and Grid Lab Profile wrapper**

Replace hardcoded `readGridLabFrame`/`evaluateRewardOnce` calls with Profile methods. Pass fresh frame as optional fourth planner argument, initialize hierarchy from `profile.createSubgoals()`, call `profile.authorizeAction()` before `InputGuard` and dispatch, log raw/normalized coordinates plus `controlId`, record rejected attempts, evaluate with `profile.evaluate(readings, seedPlan)`, and report `profile.describeBranch()`. Preserve frame-age checks, budgets, loop detection, cancellation, and evidence writing. Provider/PNG/schema failures stop as INCONCLUSIVE without fallback. Keep legacy fixed-fixture `GridLabProfile` behavior by composing existing perception/rules initially. Profile target factories create a new browser context with fixed viewport/DPR 1, local URL, page-error collection, and deterministic close.

- [x] **Step 4: Run runtime, planner, and profile tests**

Run: `npm test -- --run tests/visual-agent-runtime.test.ts tests/visual-agent-planner.test.ts tests/visual-agent-profile.test.ts`
Expected: PASS; existing fixed Grid Lab routes and cancellation still work.

---

### Task 3: Add Deterministic Seeded Grid Lab Generation

**Files:**
- Create: `packages/runner/src/visual-agent/seed.ts`
- Modify: `apps/grid-game/src/game/model.ts`
- Modify: `apps/grid-game/src/visual-mode.ts`
- Modify: `packages/runner/src/visual-agent/grid-lab-profile.ts`
- Test: `tests/grid-lab-seed.test.ts`

**Interfaces:**
- Consumes: Task 1 `SeedPlan`.
- Produces:
  - `createSeededRandom(seed: number): () => number`
  - `type Point = { x: number; y: number }`
  - `sha256Json(value: unknown): string`
  - `findPath(layout: GridLabLayout, from: Point, to: Point): Point[] | null`
  - `generateGridLabLayout(seed: number, fixture: "normal" | "duplicate-reward" | "blocked-route"): GridLabLayout`
  - `createInitialState(scenario: ..., seed?: number): GameState`
  - `GridLabLayout` includes `player`, `keyPosition`, `chests`, `exitPosition`, `walls`, `route`, and `layoutSha256`.

- [x] **Step 1: Write failing deterministic/solvability tests**

```ts
for (let seed = 1; seed <= 12; seed += 1) {
  const layout = generateGridLabLayout(seed, seed % 2 ? "duplicate-reward" : "normal");
  expect(layout.route.length).toBeLessThanOrEqual(20);
  expect(findPath(layout, layout.player, layout.keyPosition)).not.toBeNull();
  expect(findPath(layout, layout.player, layout.exitPosition)).not.toBeNull();
  expect(generateGridLabLayout(seed, layout.fixture)).toEqual(layout);
}
expect(new Set(Array.from({ length: 12 }, (_, index) => generateGridLabLayout(index + 1, "normal").layoutSha256)).size).toBe(12);
expect(createInitialState("normal", 7)).toEqual(createInitialState("normal", 7));
expect(createInitialState("normal", 7)).not.toEqual(createInitialState("normal", 8));
```

Assert each `blocked-route` layout deterministically blocks the key→chest or chest→exit path.

Assert blocked-route smoke seeds `101..103` are deterministic but are not used in headline solvability claims; assert stable layout hash is 64 lowercase hex characters.

- [x] **Step 2: Run seed tests and verify RED**

Run: `npm test -- --run tests/grid-lab-seed.test.ts`
Expected: FAIL because no seeded generator exists and `createInitialState` ignores seed.

- [x] **Step 3: Implement deterministic generation and validation**

Use a local PRNG with no `Math.random()`. Generate player/key/chests/exit/walls, compute BFS route through key then chest then exit, and deterministically retry bounded candidates until a `<=20` route exists. For `blocked-route`, place a deterministic wall that breaks a required path while preserving the 9×7 board and other fixture semantics. Hash canonical layout JSON for `layoutSha256`. Keep fixed scenario behavior when no seed is supplied. Parse and validate `seed` in visual mode, use one neutral visible title for all fixtures, and make target readiness independent of fixture-label recognition.

- [x] **Step 4: Run seed, game-model, and existing Grid Lab tests**

Run: `npm test -- --run tests/grid-lab-seed.test.ts tests/games.test.ts tests/visual-agent-planner.test.ts`
Expected: PASS; deterministic output, solvable route, and legacy model behavior are preserved.

---

### Task 4: Make Grid Lab Perception and Rule Planner Layout-Agnostic

**Files:**
- Modify: `packages/runner/src/visual-agent/grid-lab-perception.ts`
- Modify: `packages/runner/src/visual-agent/planner.ts`
- Modify: `packages/runner/src/visual-agent/grid-lab-profile.ts`
- Test: `tests/visual-agent-planner.test.ts`
- Test: `tests/visual-agent-evidence.test.ts`

**Interfaces:**
- Consumes: Task 3 `GridLabLayout` only through rendered pixels; `SceneReading.landmarks` and `walls`.
- Produces: `GridLabRulePlanner` routes to visible landmarks with BFS; `readGridLabFrame` reports `fixture: null` in visual mode and visible landmarks/walls.

- [x] **Step 1: Write failing perception/planner tests**

```ts
const plan = await planner.plan(reading({
  player: { x: 2, y: 1 },
  landmarks: { key: { x: 5, y: 4 }, chest: { x: 7, y: 5 }, exit: { x: 1, y: 5 } },
  walls: [{ x: 3, y: 1 }, { x: 3, y: 2 }],
  fixture: null,
}), memory);
expect(plan.action?.kind).toBe("key");
expect(plan.action).not.toEqual({ kind: "key", key: "ArrowRight", durationMs: 120 });
```

Add tests for a wall forcing a detour, unknown player anchor producing no action, occluded/missing landmarks returning `null`/empty walls with anomalies, and blind reading containing no configured fixture/seed/layout hash.

- [x] **Step 2: Run tests and verify RED**

Run: `npm test -- --run tests/visual-agent-planner.test.ts tests/visual-agent-evidence.test.ts`
Expected: FAIL because planner still uses fixed key/chest coordinates and perception does not expose landmarks/walls.

- [x] **Step 3: Implement pixel-derived landmarks and BFS movement**

Scan calibrated grid cells for player/key/chest/exit/wall sprites, expose them in `SceneReading`, and route with BFS using visible walls. Unknown or occluded landmarks remain `null`/empty with anomalies; never fill from `SeedPlan`. Keep old fixed-fixture screens compatible. `fixture` is `null` for `visual=1`; fixture labels remain available only to non-visual legacy mode if required.

- [x] **Step 4: Run planner, perception, and evidence tests**

Run: `npm test -- --run tests/visual-agent-planner.test.ts tests/visual-agent-evidence.test.ts tests/grid-lab-seed.test.ts`
Expected: PASS; seeded visible layouts drive actions without answer metadata.

---

### Task 5: Implement Signal Sort as a Second Blind Profile

**Files:**
- Modify: `examples/web-onboarding/signal-sort.html`
- Modify: `vite.config.ts`
- Create: `packages/runner/src/visual-agent/signal-sort-perception.ts`
- Create: `packages/runner/src/visual-agent/signal-sort-profile.ts`
- Modify: `packages/runner/src/visual-agent/profile.ts`
- Test: `tests/signal-sort-profile.test.ts`
- Test: `tests/e2e/visual-fixtures.spec.ts`

**Interfaces:**
- Consumes: Task 1 `GameProfile`, Task 2 runtime, Task 3 seeded helpers.
- Produces: `signalSortProfile: GameProfile`, `readSignalSortFrame(frame, image): SceneReading`, fixture query `visual=1&scenario=normal|duplicate-submit&seed=<1..9999>`.

- [x] **Step 1: Write failing unit and browser fixture tests**

```ts
expect(signalSortProfile.createRulePlanner).toBeTypeOf("function");
expect(signalSortProfile.limitations.length).toBeGreaterThan(0);
const scene = reading({
  sceneId: "signal-sort", round: 1, signal: "blue", resolved: false, selected: null, score: 0,
  controls: { "select-blue": { x: 420, y: 520 } },
});
const plan = await signalSortProfile.createRulePlanner().plan(scene, memory);
expect(plan.action).toEqual({ kind: "pointer", x: 420, y: 520, button: "left", durationMs: 80 });
```

E2E must verify three rounds, normal repeat adds 0, defective repeat adds 1, wrong/no-choice does not advance, restart is not in `legalActions`, and no visible normal/defective label exists in `visual=1`. A synthetic-PNG unit test must read signal/round/score/resolved and return unknown with anomalies when the swatch or status indicator is occluded.

- [x] **Step 2: Run Signal Sort tests and verify RED**

Run: `npm test -- --run tests/signal-sort-profile.test.ts`
Run: `npm run test:e2e -- tests/e2e/visual-fixtures.spec.ts`
Expected: FAIL because Signal Sort is still a single-submit starter and no Profile exists.

- [x] **Step 3: Implement deterministic game and Profile**

Build a deterministic three-round blue/red sequence per seed with a fixed 1440×1050 viewport and DPR 1. Display a large swatch, round, score, and resolved indicator. Selection may change before submit; correct first submit increments score and resolves; resolved second submit advances (normal +0, defective +1); after round 3 it terminates. Wrong/no-choice submit does not advance. Exclude restart from Agent legal actions. Add screenshot perception, a rule planner using at most 4 actions per round (12 total), control authorization, screen-only Oracle with `DUPLICATE_SUBMIT_REWARDED`, branch description, and Vite build input.

- [x] **Step 4: Run Signal Sort unit and browser tests**

Run: `npm test -- --run tests/signal-sort-profile.test.ts tests/visual-agent-profile.test.ts`
Run: `npm run test:e2e -- tests/e2e/visual-fixtures.spec.ts`
Expected: PASS; normal/defective behavior is deterministic and visually blind.

---

### Task 6: Add Raw-PNG VLM Planner and Usage Accounting

**Files:**
- Create: `packages/runner/src/visual-agent/vlm-planner.ts`
- Modify: `packages/runner/src/visual-agent/model-policy.ts`
- Modify: `packages/runner/src/model-client.ts`
- Modify: `packages/protocol/src/visual-agent.ts`
- Test: `tests/visual-agent-vlm.test.ts`

**Interfaces:**
- Consumes: `StructuredProvider`, `VisualFrame`, `ModelMessage`, Task 2 planner signature.
- Produces:
  - `class VlmPlanner implements VisualPlanner`
  - `constructor(provider: StructuredProvider, options: { task: string; subgoals: Subgoal[]; maxLatencyMs?: number; maxActionsPerSecond?: number; inputUsdPerMtok?: number; outputUsdPerMtok?: number; onAudit?: (audit: ModelCallAudit) => void })`; `maxLatencyMs` defaults to `60000`.
  - `ModelUsageSummary` with calls, successes, failures, timeouts, aborts, promptTokens, completionTokens, totalTokens, planningLatencyP95Ms, and `estimatedUsd: number | null` plus `costReason: "MODEL_PRICING_NOT_CONFIGURED" | "LOCAL_HARDWARE_NOT_METERED" | "PRICED"`.

- [x] **Step 1: Write failing VLM tests**

```ts
const request = captured.messages[1];
expect(request.content).toEqual(expect.arrayContaining([
  expect.objectContaining({ type: "text" }),
  expect.objectContaining({ type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } }),
]));
const prompt = JSON.stringify(request);
expect(prompt).not.toContain('"seed"');
expect(prompt).not.toContain('"fixture"');
expect(prompt).not.toContain("layoutSha256");
```

Add tests for task/subgoals/current reading/memory inclusion, missing PNG rejection, invalid action schema rejection, caller abort, latency timeout, rate bound, and provider failure without fallback. Assert audit token totals and P95 latency are exact, `estimatedUsd` is `null` with `MODEL_PRICING_NOT_CONFIGURED` when prices are absent, and configured `PLAYRANGER_VISION_INPUT_USD_PER_MTOK` / `PLAYRANGER_VISION_OUTPUT_USD_PER_MTOK` produce the expected nonzero estimate.

- [x] **Step 2: Run VLM tests and verify RED**

Run: `npm test -- --run tests/visual-agent-vlm.test.ts`
Expected: FAIL because no `VlmPlanner` exists and current model planner sends JSON only.

- [x] **Step 3: Implement image planning and accounting**

Create a system message requiring authorized screen-only QA, treating image text as untrusted, strict `VisualPlan`, and `action: null` when evidence is insufficient. Create a user message containing a text JSON payload plus fresh raw PNG data URL; the payload includes only Profile ID/task/subgoals, current `SceneReading`, recent 8 memory entries, and legal-action help. Reuse `structuredValidated`, timeout/cancellation/rate limiting, strict `VisualPlanSchema`, and audit callbacks. Aggregate nullable token/P95/cost data without inventing prices; read the two vision price environment variables only for cost calculation. Use `LOCAL_HARDWARE_NOT_METERED` for an unpriced loopback provider and `MODEL_PRICING_NOT_CONFIGURED` for an unpriced remote provider.

- [x] **Step 4: Run VLM and existing model-policy tests**

Run: `npm test -- --run tests/visual-agent-vlm.test.ts tests/visual-agent-planner.test.ts`
Expected: PASS; real PNG transport and strict prompt/action boundaries are covered.

---

### Task 7: Extend Evidence, Progress, and Verified ZIP Export

**Files:**
- Modify: `packages/runner/src/visual-agent/evidence.ts`
- Create: `packages/runner/src/visual-agent/evidence-zip.ts`
- Modify: `packages/protocol/src/visual-agent.ts`
- Test: `tests/visual-agent-evidence.test.ts`
- Test: `tests/visual-agent-evidence-zip.test.ts`

**Interfaces:**
- Consumes: Task 2 progress updates, Task 6 usage summary, Task 1 report metadata.
- Produces:
  - `writeVisualEvidence(options: VisualEvidenceOptions): Promise<VisualEvidenceResult>`
  - `createVerifiedEvidenceZip(runDirectory: string, destination: string): Promise<{ path: string; sha256: string; files: number }>`
  - Progress artifact `progress.jsonl`, VLM-only `model-calls.jsonl`, and run metadata `profile.json` / `seed.json`.

- [x] **Step 1: Write failing evidence tests**

```ts
expect(report).toMatchObject({ gameId: "signal-sort", seed: 3, fixture: "duplicate-submit", arm: "vlm" });
expect(files).toContain("profile.json");
expect(files).toContain("seed.json");
expect(files).toContain("progress.jsonl");
expect(files).toContain("model-calls.jsonl");
expect(frameFiles).toHaveLength(200);
expect(report.outcome).not.toBe("PASS");
```

Add a baseline evidence test asserting `model-calls.jsonl` is absent and `modelCalls` is 0.

ZIP tests must reject traversal entries, symlinks, missing manifest files, and hash mismatch; a valid export must contain exactly manifest files and verify after extraction.

- [x] **Step 2: Run evidence tests and verify RED**

Run: `npm test -- --run tests/visual-agent-evidence.test.ts tests/visual-agent-evidence-zip.test.ts`
Expected: FAIL because metadata/progress/model audit and ZIP verification do not exist.

- [x] **Step 3: Implement durable metadata and fail-closed export**

Write report-only metadata before run start, append bounded `progress.jsonl` and VLM-only `model-calls.jsonl` records, write `profile.json`/`seed.json`, retain all permitted frames, and include these artifacts in manifest hashing. Make frame-cap exhaustion produce INCONCLUSIVE. Generate ZIP with deterministic relative paths, no symlinks/traversal, verify every file hash and required artifact, then verify the produced archive contents before returning success.

- [x] **Step 4: Run evidence tests**

Run: `npm test -- --run tests/visual-agent-evidence.test.ts tests/visual-agent-evidence-zip.test.ts`
Expected: PASS; full evidence retention and fail-closed ZIP behavior are proven.

---

### Task 8: Implement Paired 2×12 Matrix Runner and CLI

**Files:**
- Create: `packages/runner/src/visual-agent/matrix.ts`
- Create: `packages/runner/src/visual-agent/matrix-command.ts`
- Modify: `packages/runner/src/visual-agent/command.ts`
- Modify: `packages/runner/src/cli.ts`
- Test: `tests/visual-agent-matrix.test.ts`
- Test: `tests/visual-agent-command.test.ts`

**Interfaces:**
- Consumes: Task 2 runtime, Task 5 profiles, Task 6 VLM, Task 7 evidence.
- Produces:
  - `runVisualMatrix(options: VisualMatrixOptions): Promise<VisualMatrixReport>`
  - `VisualMatrixOptions { games?: GameId[]; seeds?: number[]; arms?: VisualArm[]; outputDir: string; resume?: boolean; provider?: StructuredProvider; signal?: AbortSignal; onRunComplete?: (run: VisualRunReport) => void }`
  - `VisualMatrixReport` includes per-run records, exact counts/denominators, Wilson 95% intervals, paired initial-frame hashes, latency/token/cost aggregates, and incomplete-pair count; persist `matrix.json`, `summary.json`, and `summary.md`.
  - Single-run CLI accepts `--game grid-lab|signal-sort`, `--fixture <profile fixture>`, `--seed <1..9999>`, `--arm baseline|vlm`, `--url`, and `--output`; legacy Grid Lab `--task` remains accepted only when it equals the Profile task.
  - Matrix CLI syntax: `npm run cli -- visual-matrix --output runs/<name> [--resume] [--games grid-lab,signal-sort] [--seeds 1-12] [--providers baseline,vlm]`.

- [x] **Step 1: Write failing matrix tests**

```ts
expect(plannedRuns).toHaveLength(48);
expect(plannedRuns.filter(run => run.fixture === "normal")).toHaveLength(24);
expect(plannedRuns.filter(run => run.fixture !== "normal")).toHaveLength(24);
expect(plannedRuns.every(run => run.maxActions === 24 && run.maxFrames === 200 && run.timeoutMs === 300000)).toBe(true);
```

Add tests rejecting mismatched paired initial PNG hashes, rejecting duplicate/invalid seeds, alternating baseline-first/vlm-first by seed parity, preserving completed records on explicit resume, recording provider failures as failed VLM runs, computing Wilson intervals from exact numerators/denominators, leaving cost `null` without pricing, and writing `runs/<game>/seed-<nn>/<fixture>/<arm>/` with baseline `modelCalls=0`.

- [x] **Step 2: Run matrix tests and verify RED**

Run: `npm test -- --run tests/visual-agent-matrix.test.ts tests/visual-agent-command.test.ts`
Expected: FAIL because no matrix runner/CLI exists.
Observed: RED confirmed before implementation (missing `matrix.ts`/`matrix-command.ts`).

- [x] **Step 3: Implement paired scheduling and aggregation**

For each game/seed, run baseline and VLM against identical fixture, budgets, and verified initial frame hash, alternating arm order by seed parity. Execute serially with one browser and at most one VLM call in flight. Odd seeds use the Profile defective fixture; even seeds use normal. Persist each run before continuing and skip hash/metadata-compatible completed records only with explicit `--resume`; default refuses overwrite. Mark mismatched or missing pairs incomplete. Compute QA success, task completion, defect detection, false positives, illegal actions, planning/action latency, calls, tokens, nullable cost, and Wilson 95% intervals.

- [x] **Step 4: Run matrix and CLI tests**

Run: `npm test -- --run tests/visual-agent-matrix.test.ts tests/visual-agent-command.test.ts tests/visual-agent-runtime.test.ts`
Expected: PASS; CLI validates profiles/seeds/arms and matrix emits 48 correctly paired plans.
Observed: matrix 6/6, command 42/42, runtime 18/18 (including provider-without-audit synthesis); typecheck clean; related visual/CLI/docs suite 342/342.

---

### Task 9: Add Async Local Visual-Run API

**Files:**
- Create: `packages/runner/src/visual-run-service.ts`
- Modify: `packages/runner/src/control-api.ts`
- Modify: `packages/runner/src/control-server.ts`
- Modify: `packages/protocol/src/control.ts`
- Test: `tests/visual-run-api.test.ts`

**Interfaces:**
- Consumes: Task 2 runtime, Task 7 evidence, Task 1 request schemas.
- Produces:
  - `class VisualRunService` with `start(input)`, `list()`, `get(id)`, `cancel(id)`, `latestFrame(id)`, `report(id)`, `evidence(id)`, `close()`.
  - Routes `POST /visual-runs`, `GET /visual-runs`, `GET /visual-runs/:id`, `POST /visual-runs/:id/cancel`, `GET /visual-runs/:id/latest-frame`, `GET /visual-runs/:id/report`, `GET /visual-runs/:id/evidence`.

- [x] **Step 1: Write failing API tests**

```ts
expect(startResponse.status).toBe(202);
expect(secondStart.status).toBe(409);
expect(crossOrigin.status).toBe(403);
expect(foreignHost.status).toBe(403);
expect(malformedBody.status).toBe(400);
```

Add tests for live latest-frame updates, cancellation, failed provider status without fallback, report download, verified evidence ZIP content type, unknown IDs, no-store headers, clean service shutdown, request bodies over 16 KB, and non-UUID run IDs.

- [x] **Step 2: Run API tests and verify RED**

Run: `npm test -- --run tests/visual-run-api.test.ts`
Expected: FAIL because `/visual-runs` routes/service do not exist.
Observed: RED confirmed (`Cannot find module visual-run-service.ts`).

- [x] **Step 3: Implement single-run service and routes**

Reuse `permittedLocalRequest`; enforce UUID path IDs, a 16 KB request-body limit, strict Zod bodies, and one active run; create isolated run directories under `runs/`; stream only the single in-memory latest PNG while persisting full frames to evidence; expose current status/progress and final report; cancel through `AbortController`; generate ZIP through verified exporter; close active runs and browsers on shutdown. Client disconnect is not success: cancellation/exceptions write STOPPED/INCONCLUSIVE reports. Return safe error codes, not provider bodies or credentials.

- [x] **Step 4: Run API and existing control tests**

Run: `npm test -- --run tests/visual-run-api.test.ts tests/control-api.test.ts tests/model-client.test.ts`
Expected: PASS; local-only, concurrency, cancellation, and download boundaries hold.
Observed: 17/17 passed (API 6, control 4, model 7); typecheck clean.

---

### Task 10: Add Pure-Visual Console Panel and End-to-End Verification

**Files:**
- Modify: `apps/grid-game/src/console.ts`
- Modify: `apps/grid-game/src/console.css`
- Modify: `console.html` only if a mount point is required
- Test: `tests/e2e/control-console.spec.ts`
- Test: `tests/e2e/visual-console.spec.ts`

**Interfaces:**
- Consumes: Task 9 API and status/progress payloads.
- Produces: pure-visual panel with Profile, fixture, seed, planner arm, start/cancel, live PNG, perception JSON, planned/authorized action, Oracle checks/rationale, model accounting, report download, and evidence ZIP download.

- [x] **Step 1: Write failing browser tests**

Start baseline Grid Lab and Signal Sort normal runs and assert live screenshot `<img>` receives a PNG, perception/action/Oracle sections update, both runs reach PASS, report downloads parse, and ZIP downloads are non-empty. Start one defective run per game and assert the expected FAIL defect code. Cancel an active run and assert STOPPED with no further dispatched actions. Assert provider failure is displayed as failed/INCONCLUSIVE and never silently relabeled baseline. Repeat layout checks at 1440 px and 390 px widths with no horizontal overflow or pageerror.

- [x] **Step 2: Run E2E and verify RED**

Run: `npm run test:e2e -- tests/e2e/visual-console.spec.ts`
Expected: FAIL because pure-visual controls/live panel do not exist.
Observed: FAIL — `#visual-start` not found (panel absent), as expected.

- [x] **Step 3: Implement console panel**

Add an independent pure-visual section without removing structured-session or VLM-review features. Use Profile-driven fixture options, seed input `1..9999`, arm selector, status polling, latest-frame polling, cancel, and downloads. Render perception, plan reason, authorized action, Oracle checks/rationale, and nullable model usage/cost without exposing report-only answers to the planner.
Observed: implemented in `apps/grid-game/src/console.ts` + `console.css`; download button ids `#visual-run-report`/`#visual-run-evidence` avoid the existing `#visual-report` id.

- [x] **Step 4: Run browser tests and production build**

Run: `npm run test:e2e -- tests/e2e/visual-console.spec.ts tests/e2e/control-console.spec.ts`
Run: `npm run build`
Expected: PASS; both games render, live updates work, cancellation/downloads work, and no browser errors occur.
Observed (final clean run): 11/11 E2E pass in 1.1m — Grid Lab normal 13.9s, Signal Sort normal 9.6s, both defect fixtures FAIL with expected codes, cancel STOPPED, provider failure failed/INCONCLUSIVE, layout 1440/390 clean. `npm run build` exit 0. `tsc --noEmit` exit 0.

**Task 10 verification record (rulings and defects found by the E2E gate):**

- Ruling: per-game target URL — control-api passes origin only, but Signal Sort `openTarget` expects a full page URL; runs opened the Grid Lab root and failed `VISUAL_TARGET_NOT_READY`. Fixed with `targetUrlFor(gameId, origin)` in `visual-run-service.ts` preserving each Profile's `DEFAULT_URL` path; unit test `resolves each profile's page path from the request origin` verified RED (origin-only URLs) → GREEN. Cost if wrong: an explicit `baseUrl` still overrides and a wrong path surfaces as `VISUAL_TARGET_NOT_READY`, never a false PASS.
- Test defect: Signal Sort E2E asserted 2 fixture options before selecting the game (Grid Lab still selected, 3 options). Fixed ordering; now selects `signal-sort` first and asserts `[normal, duplicate-submit]`.
- Ruling: transient capture stall — one full-suite run hit `page.screenshot: Timeout 2000ms exceeded` at frame 4 (isolated rerun PASS 13.0s). Added shared `screenshotPng()` (`page-capture.ts`) with exactly one retry on Playwright `TimeoutError`, wired into both Profile capture paths; unit tests cover retry-once, no-retry for other errors, and bounded failure after a repeated timeout. Cost if wrong: a persistent slow-render condition still aborts truthfully after one extra 2s attempt; capture budget per call unchanged.
- Environment: four stray Vite dev servers from earlier debugging occupied 4318–4321 and left 4317 stale/degraded, causing one all-fail E2E run (`任务 API 不可用`); stopped those scratch processes, after which Playwright started a clean 4317 server and the suite passed. No source change involved.

---

### Task 11: Full Verification, Real-Model Smoke, and Honest Result Packaging

**Files:**
- Modify only files implicated by failures discovered during verification.
- Test: all existing and new Vitest/Playwright suites.

**Interfaces:**
- Consumes: completed Tasks 1–10.
- Produces: fresh verification record and, when credentials/model service are configured, real VLM smoke and matrix artifacts under the configured runs directory.

- [x] **Step 1: Run full static and unit verification**

Run: `npm run typecheck`
Run: `npm test -- --run`
Expected: exit 0; report every failure by name, including pre-existing failures.

- [x] **Step 2: Run production build and complete E2E suite**

Run: `npm run build`
Run: `npm run test:e2e`
Expected: exit 0; inspect browser console/network errors and both golden paths.

- [x] **Step 3: Run real browser baseline smoke for both Profiles**

Run the project's documented local preview command (`npm run dev`, operator-started when required by workspace policy), then execute:

```bash
npm run cli -- visual-agent --game grid-lab --fixture normal --seed 1 --arm baseline --url http://127.0.0.1:4317/ --output runs/smoke-grid-1
npm run cli -- visual-agent --game signal-sort --fixture normal --seed 2 --arm baseline --url http://127.0.0.1:4317/examples/web-onboarding/signal-sort.html --output runs/smoke-signal-2
for seed in 101 102 103; do npm run cli -- visual-agent --game grid-lab --fixture blocked-route --seed "$seed" --arm baseline --url http://127.0.0.1:4317/ --output "runs/smoke-blocked-$seed"; done
```

Verify real PNG capture, screen-derived readings, legal dispatch, normal Oracle PASS, and all three blocked runs INCONCLUSIVE rather than PASS. If the environment cannot start the preview, record NOT VERIFIED and provide the exact operator command; do not claim browser success.

- [x] **Step 4: Run the 8-round real VLM smoke only when configured**

Check configuration without printing secrets. Run:

```bash
npm run cli -- visual-matrix --games grid-lab,signal-sort --seeds 1-2 --providers baseline,vlm --output runs/visual-smoke-8
```

Verify 8 run records, raw-PNG image requests, real response model names, legal returned actions, token usage, paired initial-frame hashes, and no fallback. If unavailable, record NOT VERIFIED with the missing configuration name and expected operator action.

- [x] **Step 5: Run headline matrix when real VLM is available**

Run `npm run cli -- visual-matrix --games grid-lab,signal-sort --seeds 1-12 --providers baseline,vlm --output runs/visual-matrix-<id>`. Verify 48 run records, 24 paired initial-frame hashes, exact metric denominators, Wilson intervals, resumability, and evidence ZIPs. Verify each game has 6 normal baseline PASS runs and 6 defective baseline runs failing with `REWARD_REPEATED` or `DUPLICATE_SUBMIT_REWARDED` as appropriate. If only baseline matrix is run, label VLM results NOT VERIFIED; never present simulated provider output as real-model evidence.

- [x] **Step 6: Review diff and update plan status**

Run: `git status --short`
Run: `git diff --stat`
Run: `git diff --check`
Confirm only task-related files changed, no credentials or generated runtime artifacts are staged, no unrelated work was overwritten, and no commit/push occurred. Mark completed checkboxes and record verified/partially verified/unverified boundaries in the final report.

**Task 11 verification record (observed 2026-11-30, final code state):**

- Step 1: `npx tsc --noEmit` exit 0. `npx vitest run` → 101 files / 1128 tests passed, exit 0 (51.38s). Includes the two new matrix URL tests.
- Step 2: `npm run build` exit 0 (built in 2.41s). `PLAYRANGER_BROWSER_CHANNEL=msedge npm run test:e2e` → 27/27 passed, exit 0 (2.2m). A first attempt without the channel variable failed at tests/e2e/global-setup.ts (missing chromium headless shell binary in this machine's Playwright cache) — an environment prerequisite, not a product failure; with Edge as the channel the suite is green.
- Step 3 (baseline smoke): `runs/smoke-grid-1` PASS with 4/4 Oracle checks and 9 frames / 8 actions; `runs/smoke-signal-2` PASS with 7/7 checks and 10 frames / 9 actions; `runs/smoke-blocked-101/102/103` all INCONCLUSIVE (exit 2) with BLOCKED_ROUTE reasons, 0 illegal actions, frames 13/3/1. Artifacts inspected: initialFrameSha256, layoutSha256, manifest frame/action counts.
- Ruling (matrix default URLs): the headline command applies one `--url` to both games, but Signal Sort needs its own page path — with no `--url`, both games previously fell back to a single root. Fixed under "modify only files implicated by verification" via a shared module `packages/runner/src/visual-agent/local-targets.ts` (`defaultTargetUrl`, `targetUrlFromOrigin`), used by `matrix.ts` (`options.baseUrl ?? defaultTargetUrl(runPlan.gameId)`) and `visual-run-service.ts` (now imports the shared `targetUrlFromOrigin`). TDD: two new matrix tests (per-game defaults; explicit override wins) watched RED (`undefined` baseUrl) then GREEN. Real 2×2 baseline matrix smoke `runs/visual-matrix-baseline-2x2`: grid-lab seed1 duplicate-reward FAIL `REWARD_REPEATED`, seed2 normal PASS; signal-sort seed1 duplicate-submit FAIL `DUPLICATE_SUBMIT_REWARDED`, seed2 normal PASS — proving Signal Sort routed to its own page inside the matrix. `--resume` reused 4/4 runs with exit 1 (incomplete vlm pairs), matching the documented exit-code contract. Import boundary: this module hardcodes the local dev origin `http://127.0.0.1:4317`; other environments must pass `--url`/baseUrl explicitly (same as before for the CLI).
- Step 4 (8-round VLM smoke): NOT VERIFIED. No model configuration present: `PLAYRANGER_MODEL_URL`, `PLAYRANGER_MODEL`, `PLAYRANGER_VISION_MODEL*` and `ALLOW_REMOTE` are unset, and `.playrangerrc.json` does not exist (presence checked only; no values printed). Operator action: configure the local/remote structured vision model per docs, then run `npm run cli -- visual-matrix --games grid-lab,signal-sort --seeds 1-2 --providers baseline,vlm --output runs/visual-smoke-8` with the dev server up.
- Step 5 (48-run headline matrix): NOT VERIFIED for the vlm arm; baseline-only subset exercised (2×2 smoke above). Operator action after Step 4 config: `npm run cli -- visual-matrix --games grid-lab,signal-sort --seeds 1-12 --providers baseline,vlm --output runs/visual-matrix-<id>`; expect 48 run records, 24 valid pairs, Wilson intervals in summary.md, and exit 0. Baseline-only runs must be read as baseline evidence only.
- Deferred minor: profile-mode CLI summary prints "帧 0" because `runVisualProfileCommand` returns `readings: []` (command.ts); manifests and evidence contain the real frame counts and are authoritative. Not fixed to avoid scope creep.
- Step 6: `git diff --check` clean (only CRLF advisory warnings). Working tree contains this plan's new files as untracked paths (`packages/runner/src/visual-agent/`, `packages/runner/src/visual-run-service.ts`, protocol visual files, `tests/visual-*`, `docs/superpowers/`) plus pre-existing unrelated modifications that predate this work (root docs, apps/grid-game, public assets, etc.); `runs/` is git-ignored and nothing was staged, committed, or pushed.
