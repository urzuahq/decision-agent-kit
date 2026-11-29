---
Stable-Id: 01M8J7J9F8T7ZJHSRRHZZN0Q4X
Status: Done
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

- [x] Reuse the windows and name counting in `eval/compaction-losses.ts` to find what was used after each compaction.
- [x] Build each list with `buildCompactionList` from the messages before the compaction, rules only and with the model.
- [x] Add simulated compactions at earlier turns, where there is no summary to compare.
- [x] Commit only counts and shares; session text stays in `eval/out/` (ADR-8).

## Evidence

Started on 2026-11-29; Status set to InProgress by the maintainer's page decision #213, and to Done by page decision #250.

Run on 2026-11-29 at commit 3a52325 (#58), `node eval/compaction-replay.ts --exclude scratchpad --ask`, over sessions from all projects (page decision #196), with SubQ snap: 50 requests, one per point, none failed. The "on top of the summary" lines were added with `--rescore` from the same saved lists, with no new requests; 3 simulated rows from a session still being written to no longer matched and kept their first scores (`docs/evidence/TASK-25/compaction-replay-report.txt`).

- 41 sessions scanned, 6 with a point: 9 real compactions and 41 simulated points.
- Real compactions, of 722 names used afterwards: the rules-only list kept 23%, the model list 1%, the harness summary 29%; the summary plus the rules-only list would keep at most 42%, if the summarizer kept every listed name, for a list filling the 4,000-character budget.
- Simulated points, of 2,015 used: rules-only 43%, model 2%.
- The model listed about 8 names per real compaction and 6 per simulated point at 0.5, and nearly the same lists at 0.3 and 0.7.
- SPEC-4 (0.3) records the results; the losses counts were regenerated after leaving out the harness's re-sent request rows.

Not covered: whether the summarizer keeps listed names when told to, which needs live runs with the list given to the harness.
