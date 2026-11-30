# Visual Run Report

- Status: **FAIL**
- Task: `visual-1795982770482`
- Target: `grid-lab-browser:9655d6ea-375c-40ae-aec2-2a965b595cc0`
- Started: 2026-11-29T20:06:15.071Z
- Ended: 2026-11-29T20:06:20.318Z
- Elapsed: 5247 ms
- Actions: 10; model calls: 0
- Provider: baseline / grid-lab-rule-baseline
- Reason: REWARD\_REPEATED: second interaction added 15 again (15 -\> 30)

## Checks

| ID | Status | Frames | Detail |
| --- | --- | --- | --- |
| initial-coins | pass | frame-000001 | visible initial coins=0 and hasKey=false |
| key-at-zero-coins | pass | frame-000006, frame-000007 | key acquired with coins 0 -\> 0 and tick 5 -\> 6 |
| first-reward | pass | frame-000009, frame-000010 | first interaction visible coins 0 -\> 15 with tick 8 -\> 9 |
| repeat-reward | fail | frame-000010, frame-000011 | REWARD\_REPEATED: second interaction added 15 again (15 -\> 30) |

## Anomalies

No anomalies recorded.

## Branch Coverage

| Branch | Visits | Outcome | Frames |
| --- | ---: | --- | --- |
| duplicate-reward:no-key:coins-0 | 6 | failed | frame-000001, frame-000002, frame-000003, frame-000004, frame-000005, frame-000006 |
| duplicate-reward:key:coins-0 | 3 | failed | frame-000007, frame-000008, frame-000009 |
| duplicate-reward:key:coins-15 | 1 | failed | frame-000010 |
| duplicate-reward:key:coins-30 | 1 | failed | frame-000011 |

## Evidence

No evidence references recorded.

## Metrics

- Perception: 2.0964360587002098 Hz
- P95 action latency: 171 ms
- Loop probability: 0
- Anomaly recall: not-applicable

## Limitations

- Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.
- OCR and scene recognition are calibrated for the local Grid Lab fixture at 1440x1050 and DPR 1; other games require a new visual profile.
- Physical gamepad, native Windows execution, real VLA inference/training, and VM orchestration are not verified by this run.
