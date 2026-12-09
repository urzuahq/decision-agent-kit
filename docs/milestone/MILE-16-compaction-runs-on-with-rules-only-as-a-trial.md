---
Stable-Id: 01M8JJ1NG6HPWM5W90SKTDV0JP
Status: InProgress
Date: 2026-11-29
Author: beauwilliams
Epic: EPIC-3
Depends-on: MILE-9
---
# 16 — Compaction runs on with rules only as a trial

## Outcome

In the maintainer's sessions, compaction can steer the summarizer with the rules-only list, and we know whether that keeps more of what later work needs (ADR-12).

## Done means

- Compaction sends nothing to a decision provider in any mode. Evidence: TASK-26.
- With `compaction: on`, compactions alternate between steering and shadow, and the ledger records what each summary kept. Evidence: TASK-27.
- A report says whether the trial succeeded, failed or was inconclusive by ADR-12's criteria. Evidence: TASK-28.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-29 | Initial record. | **structural** |
> | 2026-12-09 | Status Planned → InProgress, by the maintainer's decision 2285 (status page): TASK-26 and TASK-29 are Done. | **structural** |
