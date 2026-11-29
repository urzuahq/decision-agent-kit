---
Stable-Id: 01M8J7J9F8T7ZJHSRRHZZN0Q4X
Status: InProgress
Kind: feature
Milestone: MILE-9
Depends-on: TASK-9
Date: 2026-11-28
Author: beauwilliams
---
# 25 — Replay recorded compactions to compare the model's list with rules alone

## Outcome

For each recorded compaction, and for simulated ones at earlier turns, we know how many of the names the agent used afterwards the kit's list would have kept: with the model's picks, with rules alone, and, on real compactions, with the harness's summary alone. SPEC-4 requires this before compaction may leave shadow mode.

## Acceptance checks

- A replay command runs the compaction list over recorded Claude Code sessions, at each real compaction and at simulated ones, and reports kept-and-used, noise and refetches avoided for the model list, the rules-only list and, on real compactions, the summary — evidence: code:docs/evidence/TASK-25/compaction-replay-report.txt
- Without `--ask` the replay sends nothing; with it, it sends only what SPEC-4 "What leaves the machine" allows — evidence: test:tests/compaction-replay.test.ts
- The report states that names are a proxy, that use leaving no trace is not counted, and how many sessions and compactions it covers — evidence: code:docs/evidence/TASK-25/compaction-replay-report.txt

## Plan

- [ ] Reuse the windows and name counting in `eval/compaction-losses.ts` to find what was used after each compaction.
- [ ] Build each list with `buildCompactionList` from the messages before the compaction, rules only and with the model.
- [ ] Add simulated compactions at earlier turns, where there is no summary to compare.
- [ ] Commit only counts and shares; session text stays in `eval/out/` (ADR-8).

## Evidence

Started on 2026-11-29; Status set to InProgress by the maintainer's page decision #213.
