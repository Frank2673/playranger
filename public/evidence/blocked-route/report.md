# Visual Run Report

- Status: **INCONCLUSIVE**
- Task: `visual-1795982786442`
- Target: `grid-lab-browser:008df2cd-bd3c-4666-90fc-33fa5c175b04`
- Started: 2026-11-29T20:06:30.399Z
- Ended: 2026-11-29T20:06:31.672Z
- Elapsed: 1273 ms
- Actions: 0; model calls: 0
- Provider: baseline / grid-lab-rule-baseline
- Reason: BLOCKED\_ROUTE: visual fixture reports an obstructed route; no input dispatched

## Checks

| ID | Status | Frames | Detail |
| --- | --- | --- | --- |
| initial-coins | pass | frame-000001 | visible initial coins=0 and hasKey=false |
| key-at-zero-coins | not-reached |  | no visible false -\> true key acquisition while coins remained 0 |
| first-reward | not-reached |  | first reward cannot be evaluated without key preconditions |
| repeat-reward | not-reached |  | second reward cannot be evaluated without a passing first reward |

## Anomalies

No anomalies recorded.

## Branch Coverage

| Branch | Visits | Outcome | Frames |
| --- | ---: | --- | --- |
| blocked-route:no-key:coins-0 | 1 | skipped | frame-000001 |

## Evidence

No evidence references recorded.

## Metrics

- Perception: 0.7855459544383347 Hz
- P95 action latency: 0 ms
- Loop probability: 0
- Anomaly recall: not-applicable

## Limitations

- Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.
- OCR and scene recognition are calibrated for the local Grid Lab fixture at 1440x1050 and DPR 1; other games require a new visual profile.
- Physical gamepad, native Windows execution, real VLA inference/training, and VM orchestration are not verified by this run.
