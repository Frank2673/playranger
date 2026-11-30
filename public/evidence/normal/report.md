# Visual Run Report

- Status: **PASS**
- Task: `visual-1795982728307`
- Target: `grid-lab-browser:11ec6b1d-d42c-4d4b-aecb-01003088aa16`
- Started: 2026-11-29T20:05:57.249Z
- Ended: 2026-11-29T20:06:03.597Z
- Elapsed: 6348 ms
- Actions: 10; model calls: 0
- Provider: baseline / grid-lab-rule-baseline
- Reason: VISUAL\_REWARD\_ONCE\_VERIFIED: observed coins 0 -\> 15 -\> 15 with two processed interactions

## Checks

| ID | Status | Frames | Detail |
| --- | --- | --- | --- |
| initial-coins | pass | frame-000001 | visible initial coins=0 and hasKey=false |
| key-at-zero-coins | pass | frame-000006, frame-000007 | key acquired with coins 0 -\> 0 and tick 5 -\> 6 |
| first-reward | pass | frame-000009, frame-000010 | first interaction visible coins 0 -\> 15 with tick 8 -\> 9 |
| repeat-reward | pass | frame-000010, frame-000011 | second interaction kept coins at 15 with tick 9 -\> 10 |

## Anomalies

No anomalies recorded.

## Branch Coverage

| Branch | Visits | Outcome | Frames |
| --- | ---: | --- | --- |
| normal:no-key:coins-0 | 6 | passed | frame-000001, frame-000002, frame-000003, frame-000004, frame-000005, frame-000006 |
| normal:key:coins-0 | 3 | passed | frame-000007, frame-000008, frame-000009 |
| normal:key:coins-15 | 2 | passed | frame-000010, frame-000011 |

## Evidence

No evidence references recorded.

## Metrics

- Perception: 1.7328292375551355 Hz
- P95 action latency: 195 ms
- Loop probability: 0
- Anomaly recall: not-applicable

## Limitations

- Observation is screenshot-only; no DOM, accessibility tree, storage, canvas objects, page scripts, game API, memory, SDK, or structured bridge is read.
- OCR and scene recognition are calibrated for the local Grid Lab fixture at 1440x1050 and DPR 1; other games require a new visual profile.
- Physical gamepad, native Windows execution, real VLA inference/training, and VM orchestration are not verified by this run.
