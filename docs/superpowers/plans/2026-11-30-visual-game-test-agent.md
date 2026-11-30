# Visual Game Test Agent Implementation Plan

> **For agentic workers:** Implement task-by-task with tests first. This session uses parallel independent workers where files do not overlap. Do not commit automatically.

**Goal:** Build an authorized, screen-only game testing agent with screenshot perception, OCR, safe input, bounded memory, hierarchical planning, visual verification, evidence reports, scheduling, and Windows/browser adapters.

**Architecture:** Preserve the existing structured `window.playranger` channel. Add a separate visual-agent channel whose observation input is screenshot bytes only; it must not read DOM, accessibility, storage, canvas objects, page scripts, game APIs, memory, SDK, or the structured bridge. Browser Grid Lab is the first real target; Windows desktop capture/input is an explicit authorized adapter; VLA and VM integrations are validated interfaces until real providers are configured and verified.

**Tech Stack:** TypeScript, Node.js 24, Vitest, Playwright, Zod; project-local PNG decoder (color types 0/2/4/6, 8-bit, non-interlaced, filters 0–4); Windows PowerShell only for explicit desktop capture/input adapters.

**Spec:** `docs/superpowers/specs/2026-11-29-grid-lab-screen-only-mvp1-design.md` and the approved《自动化游戏试玩与测试智能体｜技术需求规格》.

## Global Constraints

- Authorized internal testing, accessibility research, and local fixtures only.
- No memory reading, reverse engineering, process injection, game tampering, anti-cheat bypass, concealment, or production automation.
- Never claim native Windows, VLA, model gain, deployment, upload, or VM execution without a real run and evidence.
- Pure-screen execution must not consume structured game state or `window.playranger`.
- Default viewport `1440x1050`, DPR `1`, perception target `4 Hz`, one screenshot in flight, frame freshness `<=750 ms`, checkpoint timeout `2 s`, runtime `<=60 s`, `<=24` actions, `<=4 actions/s`.
- Evidence labels: 已验证 / 部分验证 / 未验证.
- Do not read `.env`, credentials, hidden secrets, or unrelated sensitive files.
- Do not modify external games or assets.
- No auto-commit; preserve all existing uncommitted work.
- `.ps1` files must be UTF-8 with BOM.

## Review Focus

- A stale, duplicated, mismatched, or wrong-window frame must never authorize input (Task 2, Task 5).
- Missing or low-confidence OCR/scene evidence must produce `INCONCLUSIVE`, never invented state (Task 2, Task 6).
- Model/VLA output must be schema-validated, rate-limited, cancellable, and cannot silently fall back to fake AI (Task 4, Task 8).
- Loop memory must bound growth and distinguish harmless waiting from repeated failed actions (Task 7).
- Scheduling must isolate artifacts, reject shared mutable state, and report unavailable VM providers honestly (Task 9).
- Final claims must be backed by real browser/native execution evidence, not only unit tests (Task 10).

---

### Task 1: Shared Visual-Agent Protocol

**Files:**
- Create: `packages/protocol/src/visual-agent.ts`
- Modify: `packages/protocol/src/index.ts`
- Create: `tests/visual-agent-protocol.test.ts`

**Interfaces:**
- Produces strict schemas/types for `VisualFrame`, `OcrToken`, `SceneReading`, `VisualAction`, `Subgoal`, `ExpectedVisualCue`, `MemoryRecord`, `StateAbstraction`, `AnomalyPolicy`, `BranchCoverage`, `VisualRunReport`, `IsolationProvider`, `AgentScheduler`.
- Consumes no existing structured `Observation` types.

- [x] Write failing tests for schema acceptance, unknown-field rejection, bounded collections, action validation, report verdicts, and isolation identifiers.
- [x] Run `npm test -- tests/visual-agent-protocol.test.ts`; expect failure because the module is missing.
- [x] Implement the protocol and export it without changing the existing bridge contract.
- [x] Run the test and `npm run typecheck`.

### Task 2: Frame Sampling, PNG Decode, OCR, and Fixed-Scene Recognition

**Files:**
- Create: `packages/runner/src/visual-agent/frame-source.ts`
- Create: `packages/runner/src/visual-agent/png.ts`
- Create: `packages/runner/src/visual-agent/ocr.ts`
- Create: `packages/runner/src/visual-agent/grid-lab-perception.ts`
- Create: `tests/visual-agent-perception.test.ts`

**Interfaces:**
- Consumes `VisualFrame`, `SceneReading`, `OcrToken`.
- Produces `FrameSampler`, `OcrProvider`, `TemplateOcrProvider`, `readGridLabFrame(frame): SceneReading`.
- `FrameSampler` enforces one capture in flight, target 4 Hz, dynamic fast-mode rate, freshness, binding, and cancellation.

- [x] Write failing tests for serialized capture, stale rejection, fixture switching, digit OCR from generated glyph fixtures, key/coins/tick recognition, wrong-layout rejection, and low-confidence `unknown` readings.
- [x] Run the test; expect failure.
- [x] Implement bounded sampling, PNG decode, template OCR, and calibrated Grid Lab pixel regions.
- [x] Run the test and typecheck.

### Task 3: Browser Screen-Only Target and Evidence Writer

**Files:**
- Create: `packages/runner/src/visual-agent/browser-target.ts`
- Create: `packages/runner/src/visual-agent/evidence.ts`
- Create: `tests/visual-agent-evidence.test.ts`

**Interfaces:**
- Consumes `ScreenTarget` / `ScreenAction` from `screen-test/contract.ts`, `FrameSampler`, `EvidenceSink`.
- Produces `openGridLabScreenTarget(options)`, `createVisualEvidence(runRoot)`.
- Evidence writes `report.json`, `actions.jsonl`, `frames/*.png`, `manifest.json`, `report.md` with SHA-256 hashes and relative paths only.

- [x] Write failing tests for path traversal, hash integrity, frame/action ordering, cancellation, missing evidence, and sanitized report content.
- [x] Run the test; expect failure.
- [x] Implement browser target using screenshots and Playwright keyboard/mouse only; use calibrated coordinates, not DOM selectors or bridge state.
- [x] Implement bounded evidence persistence.
- [x] Run tests and typecheck.

### Task 4: Safe Keyboard/Mouse/Gamepad Execution

**Files:**
- Create: `packages/runner/src/visual-agent/input.ts`
- Create: `packages/runner/src/visual-agent/action-schema.ts`
- Create: `tests/visual-agent-input.test.ts`

**Interfaces:**
- Consumes `VisualAction`, fresh `VisualFrame`, `AbortSignal`.
- Produces `InputGuard`, `BrowserInputDriver`, `WindowsInputDriver`, `GamepadInputDriver`, `validateVisualAction`.
- Supports key, pointer move/click, relative analog movement, and gamepad buttons/sticks with bounded values and debounce.

- [x] Write failing tests for rate limiting, debounce, stale-frame rejection, coordinate bounds, dangerous keys, cancellation, analog clamping, and unknown action rejection.
- [x] Run the test; expect failure.
- [x] Implement guards and drivers. Windows/gamepad drivers must fail explicitly when their provider is unavailable.
- [x] Run tests and typecheck.

### Task 5: Windows Desktop Capture and Native Input Adapters

**Files:**
- Create: `packages/runner/src/visual-agent/windows-target.ts`
- Create: `scripts/visual-agent/capture-screen.ps1`
- Create: `scripts/visual-agent/send-input.ps1`
- Create: `tests/visual-agent-windows.test.ts`

**Interfaces:**
- Produces `openWindowsScreenTarget(options)` and provider health diagnostics.
- Requires explicit `--windows` authorization and a caller-supplied target window title or screen region.
- Captures pixels and sends low-frequency input only; never reads process memory.

- [x] Write failing tests for non-Windows rejection, missing authorization, invalid regions/window names, cancellation, and helper output validation.
- [x] Run the test; expect failure.
- [x] Implement BOM-encoded PowerShell helpers and strict Node-side protocol parsing.
- [x] Run tests and typecheck. Real desktop execution is verified only in Task 10 with visible user authorization.

### Task 6: Visual Oracle, Anomaly Policies, and Standard Report

**Files:**
- Create: `packages/runner/src/visual-agent/oracle.ts`
- Create: `packages/runner/src/visual-agent/report.ts`
- Create: `tests/visual-agent-oracle.test.ts`

**Interfaces:**
- Consumes `Subgoal`, `ExpectedVisualCue`, `SceneReading`, action history, branch coverage.
- Produces `evaluateSubgoal`, `applyAnomalyPolicy`, `renderVisualReport`, `VisualRunReport`.
- Verdicts: `PASS`, `FAIL`, `INCONCLUSIVE`, `STOPPED`; policies: retry, skip, terminate.

- [x] Write failing tests for reward-once pass/fail/inconclusive, stale evidence, retry limits, skip/terminate behavior, anomaly screenshot references, elapsed time, branch coverage, and honest unavailable-provider notes.
- [x] Run the test; expect failure.
- [x] Implement deterministic visual checks and report rendering.
- [x] Run tests and typecheck.

### Task 7: Short/Long-Term Memory, State Abstraction, and Loop Prevention

**Files:**
- Create: `packages/runner/src/visual-agent/memory.ts`
- Create: `tests/visual-agent-memory.test.ts`

**Interfaces:**
- Consumes frames/readings/actions/subgoals/results.
- Produces `VisualMemory`, `StateAbstractor`, `LoopDetector`, `summarizeMemory`.
- Short-term records are bounded; long-term summaries include milestones, failure attempts, risks, and branch outcomes; loop detector emits evidence-backed reasons.

- [x] Write failing tests for bounded memory, fingerprint stability, repeated-action detection, no-progress detection, recovery after progress, summary redaction, and persisted restart restoration.
- [x] Run the test; expect failure.
- [x] Implement deterministic memory and loop detection.
- [x] Run tests and typecheck.

### Task 8: Hierarchical Planner, Replanning, and Validated Model/VLA Actions

**Files:**
- Create: `packages/runner/src/visual-agent/planner.ts`
- Create: `packages/runner/src/visual-agent/model-policy.ts`
- Create: `tests/visual-agent-planner.test.ts`

**Interfaces:**
- Consumes natural-language task, scene profile, memory, oracle feedback, optional `ModelClient`.
- Produces `HierarchicalPlanner`, `RulePlanner`, `ModelPlanner`, `replan`, `VlaActionStream`.
- Model actions use strict schemas and must not silently fall back to baseline.

- [x] Write failing tests for task decomposition, expected visual cues, blocked-route replanning, repeated-failure escalation, invalid model JSON, stream cancellation, latency timeout, and action-rate limit.
- [x] Run the test; expect failure.
- [x] Implement deterministic hierarchy plus schema-validated optional model/VLA adapter.
- [x] Run tests and typecheck.

### Task 9: Multi-Agent Scheduling and Isolation Interfaces

**Files:**
- Create: `packages/runner/src/visual-agent/scheduler.ts`
- Create: `packages/runner/src/visual-agent/isolation.ts`
- Create: `tests/visual-agent-scheduler.test.ts`

**Interfaces:**
- Produces `AgentScheduler`, `LocalProcessProvider`, `IsolationProvider`, `VmIsolationProvider`.
- Each agent has a unique run root, browser context/process, abort scope, resource budget, and artifact manifest.
- VM provider is an interface with explicit unavailable status; no VM is claimed without a real provider.

- [x] Write failing tests for bounded concurrency, cancellation isolation, artifact-root isolation, shared-state rejection, timeout cleanup, provider failure, and deterministic result ordering.
- [x] Run the test; expect failure.
- [x] Implement scheduler and providers without mutating shared game state.
- [x] Run tests and typecheck.

### Task 10: Integrated Runtime, CLI, and Real Acceptance

**Files:**
- Create: `packages/runner/src/visual-agent/runtime.ts`
- Create: `packages/runner/src/visual-agent/command.ts`
- Modify: `packages/runner/src/cli.ts`
- Modify: `packages/runner/src/usage.ts`
- Create: `tests/visual-agent-runtime.test.ts`
- Create: `tests/e2e/visual-agent.spec.ts`

**Interfaces:**
- Produces `runVisualAgent(options)`, `runVisualAgentCommand(args, root)`, CLI command `visual-agent`.
- Exit codes: `0` pass, `1` visual assertion failure, `2` insufficient evidence, `3` stopped/invalid arguments.
- CLI flags: `--task`, `--fixture`, `--target browser|windows`, `--url`, `--output`, `--provider baseline|model`, `--windows` authorization.

- [x] Write failing runtime tests using a synthetic frame/input target for normal, defective, blocked, stale, cancellation, and provider-failure paths.
- [x] Run the test; expect failure.
- [x] Implement runtime composition and CLI wiring.
- [x] Add Playwright acceptance that starts the real Vite app, runs browser screen-only mode, verifies report/evidence, and confirms no page errors.
- [x] Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run test:e2e`.
- [x] Run the CLI against real Grid Lab and preserve the generated run directory as evidence.
- [x] If the user authorizes a visible desktop test, run Windows adapter; otherwise label it 未验证 with the exact command and rollback.

## Verification Matrix

- Unit/schema: `npm test`
- Types/build: `npm run typecheck && npm run build`
- Existing structured channel: `npm run test:e2e`
- New real browser visual channel: `npm run test:e2e -- tests/e2e/visual-agent.spec.ts`
- CLI browser run: `npm run cli -- visual-agent --task "拿到钥匙并验证宝箱只发一次奖励" --fixture normal --target browser --url http://127.0.0.1:4317 --output runs/visual-agent-browser`
- Windows adapter: explicit visible authorization required; otherwise 未验证.

## Verification Record (2026-11-30)

**已验证：**
- `npm test`: 91 files, 1011 tests passed.
- `npm run typecheck && npm run build`: passed; 2159 modules transformed.
- `PLAYRANGER_BROWSER_CHANNEL=msedge npm run test:e2e`: 17/17 passed.
- Cold-start control-console stress: 12/12 passed with Playwright-managed Vite; assertions and per-test timeout unchanged.
- Real CLI browser evidence:
  - `runs/visual-agent-verified-20261130-normal`: PASS, exit 0, 10 actions, 11 frames, 0 page errors.
  - `runs/visual-agent-verified-20261130-duplicate-reward`: FAIL / `REWARD_REPEATED`, exit 1, 10 actions, 11 frames, 0 page errors.
  - `runs/visual-agent-verified-20261130-blocked-route`: INCONCLUSIVE / `BLOCKED_ROUTE`, exit 2, 0 actions, 1 frame, 0 page errors.

**部分验证：**
- Screenshot-only recognition and planning are calibrated to Grid Lab at `1440x1050`, DPR `1`; no generic cross-game accuracy claim.
- Browser execution uses the installed Edge channel; bundled Playwright Chromium is not installed.

**未验证：**
- Native visible Windows capture/input: requires the user to supply a visible test window and explicit authorization.
- Real configured model/VLA execution and VLA training/fine-tuning.
- Real VM orchestration; only local process isolation and unavailable-provider contracts are implemented.

Windows manual command (only after visible authorization; replace the title with the actual authorized window title):

```bash
npm run cli -- visual-agent --task "拿到钥匙并验证宝箱只发一次奖励" --target windows --windows --window-title "<授权窗口标题>" --output runs/visual-agent-windows-manual
```

Expected: a new evidence directory under `runs/` with `report.json`, `actions.jsonl`, frames, and `manifest.json`. Rollback: press `Ctrl+C` immediately, close only the authorized test window if it was opened for this test, and retain the evidence directory for audit; the adapter does not change registry, network, or persistent settings.

## Non-Goals for This Implementation

- No real VLA training or fine-tuning pipeline; only validated streaming action interface.
- No real cloud VM orchestration; only isolation contracts and local process isolation.
- No generic OCR accuracy claim beyond calibrated fixtures and any explicitly configured provider.
- No anti-cheat evasion, hidden input, process memory access, or external-game modification.
- No automatic patch merge, production deployment, contest upload, or commit.
