# Developer Onboarding Implementation Plan

> **For agentic workers:** Use the repository's TDD workflow and verify each boundary before claiming compatibility.

**Goal:** Give a developer an offline way to check two builds, capture a reproducible regression, and hand it off locally.

**Architecture:** Reuse `PilotBridge`, pilot fact checks and runner hashing. Add a versioned three-path plan and an offline browser entry, leaving the grid runner and historical artifact format unchanged. The sample is a different game, not a customer pilot.

**Spec:** [Engineering blueprint](../../STRATEGY-2026-11-22-TECH.md) and the agreed developer-onboarding scope.

## Global Constraints

- No new dependencies. Execute only explicit local, trusted test builds. External execution requires a separately recorded, current scope grant. Keep build and grant files out of the evidence bundle.
- No model, remote URLs, automatic source changes, or automatic issue submission.
- No claim of customer use, independent human replay, integration savings or payment without separate evidence.

## Review Focus

Check mismatched build content, missing/expired authorization, missing or stale bridge data, nondeterministic reruns, and modified evidence.

## Tasks

- [x] Pin the plan, known-failure classification and authorization in unit tests; implement validation using existing pilot schemas.
- [x] Exercise the browser flow end to end with the bundled game, including fresh replay and hash checks. Persist a portable evidence manifest and JSON/Markdown drafts.
- [x] Document the smallest run, external handoff and a blank customer validation record; run the existing repository gates.
