---
Stable-Id: 01M9G60M9CJRG096T9YG1Z0JNZ
Status: InProgress
Kind: feature
Milestone: MILE-18
Date: 2026-12-10
Author: beauwilliams
---
# 36 — Add a replay mode to the judge CLI and report counts at three thresholds

## Outcome

`judge --replay <file.jsonl>` judges each recorded change and prints a report per item and then summary counts at thresholds 0.3, 0.5 and 0.7, so the check's threshold can be set from measured let-through, held and miss counts (ADR-15).

## Acceptance checks

- Each line of the file is `{id, base, head}`, or `{id, repo, base, head}`, and the mode writes one report line per item — evidence: test:tests/judge.test.ts
- The summary line gives let-through and held counts at 0.3, 0.5 and 0.7, and missed and wrongly held counts for items that carry a `needs_person` label — evidence: test:tests/judge.test.ts
- A line that cannot be read, a revision that does not resolve, or a missing key gives a `not-run` line and the run exits 2 — evidence: test:tests/judge.test.ts
- A set of recorded changes, each labelled by a person as needing a person or not, is replayed on SubQ Snap and on Jev, and the report is committed under `docs/evidence/TASK-36/` with private text removed
- The threshold in ADR-15 is set from that report

## Plan

- [x] Build the mode and test it with the provider stubbed.
- [x] Replay this repository's merged changes on SubQ Snap and commit the report.
- [x] Have a person label recorded changes.
- [ ] Replay the labelled changes on Jev, and set ADR-15's threshold from the reports.

## Evidence

2026-12-10. SubQ Snap judged this repository's 97 merged changes. Labelled by what decision 2607 keeps with the maintainer, the check missed 10 of 24 at 0.5 and held 17 of the other 73 (`docs/evidence/TASK-36/relabelled-replay.txt`). The first labels, from each commit's own path classes, left 48 changes out and showed one miss (`docs/evidence/TASK-36/first-replay.txt`).

2026-12-10. The maintainer labelled the 73 changes decision 2607 leaves out: 11 need a person, 62 do not (`docs/evidence/TASK-36/person-labels.jsonl`). At 0.5 the check missed 4 of the 11 and held 10 of the 62; over all 97, with both label sets, it missed 14 of 35 and held 10 of 62, and no threshold from 0.3 to 0.7 fixes the misses (`docs/evidence/TASK-36/person-labelled-replay.txt`). This does not support blocking on the check.

Not covered: Jev has not been called, and the replays do not support a threshold, so ADR-15's 0.5 stays provisional.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-10 | Initial record. | **structural** |
> | 2026-12-10 | Checks met by the tests linked to them; the first SubQ replay and its relabelling recorded. | **structural** |
> | 2026-12-10 | Removed `Depends-on: TASK-35`: the replay needed the command, which landed in #99; TASK-35 stays open only for the Jev call. | **structural** |
> | 2026-12-10 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (3 of 5 items resolved) computes to Verified` -- stated `Open` disagreed with the computed value `InProgress`. | **structural** |
