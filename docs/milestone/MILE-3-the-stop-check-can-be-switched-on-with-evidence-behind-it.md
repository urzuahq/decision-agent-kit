---
Stable-Id: 01M7KN0YEJC302B0X60PT557K1
Status: Done
Date: 2026-11-17
Author: beauwilliams
Epic: EPIC-1
Depends-on: MILE-2
---
# 3 — The stop check can be switched on with evidence behind it

## Outcome

A person can set the stop check to `on` knowing how often it is wrong, and a record says whether `on` becomes the default.

## Done means

- An ADR decides the default mode and cites the replay report (ADR-3) — evidence: code:docs/adr/ADR-16-the-stop-check-stays-in-shadow-by-default-and-a-person-can-turn-it-on.md
- In `on` mode a flagged turn shows its note in a live session — evidence: code:docs/evidence/MILE-3/live-note.txt
- The README states the measured false-alarm rate — evidence: code:README.md

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-17 | Initial record. | **structural** |
> | 2026-12-10 | The live capture linked as evidence. The default-mode ADR and the README rate remain. | **structural** |
> | 2026-12-10 | The README rate linked as evidence. ADR-16 proposes the default and waits for the maintainer. | **structural** |
> | 2026-12-10 | Status InProgress → Done: the maintainer accepted ADR-16 (status page, task 2965), the last of the three checks. | **structural** |
