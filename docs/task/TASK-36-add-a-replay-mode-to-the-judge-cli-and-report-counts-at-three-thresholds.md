---
Stable-Id: 01M9G60M9CJRG096T9YG1Z0JNZ
Status: Open
Kind: feature
Milestone: MILE-18
Depends-on: TASK-35
Date: 2026-12-10
Author: beauwilliams
---
# 36 — Add a replay mode to the judge CLI and report counts at three thresholds

## Outcome

`judge --replay <file.jsonl>` judges each recorded change and prints a report per item and then summary counts at thresholds 0.3, 0.5 and 0.7, so the check's threshold can be set from measured let-through, held and miss counts (ADR-15).

## Acceptance checks

- Each line of the file is `{id, base, head}`, or `{id, repo, base, head}`, and the mode writes one report line per item
- The summary line gives let-through and held counts at 0.3, 0.5 and 0.7, and missed and wrongly held counts for items that carry a `needs_person` label
- A line that cannot be read, a revision that does not resolve, or a missing key gives a `not-run` line and the run exits 2
- A set of recorded changes, each labelled by a person as needing a person or not, is replayed on SubQ Snap and on Jev, and the report is committed under `docs/evidence/TASK-36/` with private text removed
- The threshold in ADR-15 is set from that report

## Plan

- [x] Build the mode and test it with the provider stubbed. It has not been run live.
- [ ] Choose and label the recorded changes.
- [ ] Replay them on each provider, commit the report, and amend ADR-15's threshold from it.

## Evidence

2026-12-10. The first three checks are met by `cli/judge.ts` and `tests/judge.test.ts`; their evidence clauses are added when TASK-35 and this task move to InProgress. The mode has been tested with the provider stubbed and not run live.
