---
Stable-Id: 01M7KN11HMK2NW2EB5Y19XH4JS
Status: InProgress
Date: 2026-11-17
Author: beauwilliams
Epic: EPIC-3
Depends-on: MILE-8
---
# 9 — Compaction's shadow record is checked against what later turns needed

## Outcome

We know how often an item the kit would have dropped was read or referred to afterwards.

## Done means

- A report compares dropped items with what later turns read or referred to. Evidence: the report.
- The report states that it counts explicit reads and references only, and not use that leaves no trace. Evidence: the report.
- An ADR decides whether compaction may leave shadow mode, citing the report. Evidence: the ADR.

## Evidence

Status set to InProgress by the maintainer's page decision #213 (2026-11-29), as TASK-25 started.
