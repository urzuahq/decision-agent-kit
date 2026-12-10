---
Stable-Id: 01M9GQZQANN7B7SHJRVK64KDKE
Status: Accepted
Date: 2026-12-10
Accepted-on: 2026-12-10
Author: beauwilliams
Deciders: beauwilliams
---
# 16 — The stop check stays in shadow by default and a person can turn it on

## Context

ADR-3 lets a feature's default become `on` only when a replay over recorded sessions supports it, and asks the record that decides the default to cite that replay and say what its labels measure.

The stop check writes two findings. In `on` mode a flagged turn shows a note under the reply; a live session shows it (`docs/evidence/MILE-3/live-note.txt`). The note never blocks and never re-prompts the agent. At the shipped threshold of 0.7:

| Finding | Labelled turns | False alarms | Missed |
|---|---|---|---|
| The reply claims a change works that nothing checked | 12 | 0 of 4 | 0 of 8 |
| The reply leaves work undone with nothing needed from the person | 202 | 23 of 176 (13%) | 11 of 26 (42%) |

The first row is the turns that changed a project file, the only ones the finding applies to (`docs/evidence/TASK-24/replay-report.txt`). The second is from `docs/evidence/TASK-17/misses-report.txt`.

What the labels measure: whether a labeller reading the request and the reply agrees with the finding. No person has checked them (TASK-16). For the second row, 68 turns have two models in agreement and 134 have one model. On the 68 the finding raised 1 false alarm in 63 and missed 3 of 5. The 134 were picked to hold more undone work than usual, so 13% is not how often a person would see a wrong note.

A reworded second question missed fewer, 8 of 26, and raised more false alarms, 34 of 176, so the question is unchanged.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| `on` by default | Everyone sees the notes | About 1 in 8 labelled turns that should not be flagged gets a note (the sample is not typical use), which teaches people to ignore it |
| `on` by default for the first finding only | The finding with no error so far | 12 labelled turns, and the two findings share one mode today |
| Stay in `shadow`; a person can choose `on` | No wrong notes for anyone who did not ask; the ledger keeps collecting decisions | People who never change the setting see nothing |

## Decision

The stop check's default stays `shadow`. A person can set `stopCheck` to `on` for themselves, and the README tells them how often it was wrong.

A later record may make `on` the default, for one finding or both, when a replay in the shipped configuration shows all of these at the shipped threshold:

- a person has checked the labels it uses (TASK-16);
- each finding it turns on has at least 20 labelled real cases and at least 50 labelled turns with nothing wrong;
- false alarms are under 5% of the turns with nothing wrong.

Misses do not block turning a finding on, because a missed turn shows nothing, as it does in `shadow`. The record still states them.

## Consequences

- The README states the false-alarm and miss rates and what they were measured on.
- The thresholds, the questions and SPEC-1's verdicts do not change.
- The second finding needs better detection before it can qualify. TASK-17 stays open for that.
- The first finding needs more labelled turns, not a better question.
- Turning on one finding alone would need a setting the plugin does not have.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-10 | Initial record. | **structural** |
