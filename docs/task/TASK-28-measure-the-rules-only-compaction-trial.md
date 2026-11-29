---
Stable-Id: 01M8JHS70AS5ZT33874PPRW31G
Status: Open
Kind: feature
Milestone: MILE-16
Depends-on: TASK-27
Date: 2026-11-29
Author: beauwilliams
---
# 28 — Measure the rules-only compaction trial

## Outcome

We know whether the rules-only `on` trial met ADR-12's success criteria or hit a stop criterion.

## Acceptance checks

- A report over the trial's ledger entries gives, per compaction and in total, the share of listed names the summary held in `on` and in shadow compactions, and each summary's size against ADR-12's baseline. Evidence: `docs/evidence/TASK-28/trial-report.txt`.
- A replay over the trial sessions gives the share of names used afterwards that the summary held, for `on` and shadow compactions in the same period. Evidence: `docs/evidence/TASK-28/trial-report.txt`.
- The report states whether the trial succeeded, failed or was inconclusive, criterion by criterion. Evidence: `docs/evidence/TASK-28/trial-report.txt`.

## Plan

- [ ] Read `on` and `shadow` compaction entries from the ledger, counts only.
- [ ] Reuse `eval/compaction-replay.ts` for the downstream share.

## Evidence

None yet.
