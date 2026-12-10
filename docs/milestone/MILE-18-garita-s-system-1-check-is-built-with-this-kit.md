---
Stable-Id: 01M9G60GMDM6X66VE7TDE5JKKK
Status: InProgress
Date: 2026-12-10
Author: beauwilliams
Epic: EPIC-4
---
# 18 — garita's System 1 check is built with this kit

## Outcome

garita can run a System 1 check that this kit builds: a command that judges a git change by asking a decision model one question and prints a garita check report whose score is judged against a declared threshold. garita runs it in observe mode on every pull request and blocks nothing on it yet.

The maintainer, on 2026-12-10: "We want to get to using SubQ or Jev as fast as possible ... and then we are going to move to getting System 1 working and proven as fast as possible." The check is the first thing garita runs that is built with the kit (garita RFC-3, section 2).

## Done means

- The command exists and its tests stub the provider and make no network call. Evidence: `cli/judge.ts` and `tests/judge.test.ts`.
- A live call on SubQ Snap and one on Jev each return a score and a report. Evidence: the reports, committed under `docs/evidence/MILE-18/` with private text removed (ADR-8).
- A replay report over recorded changes gives let-through, held and miss counts at thresholds 0.3, 0.5 and 0.7. Evidence: the report, committed under `docs/evidence/MILE-18/` with private text removed (ADR-8).

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-10 | Initial record. | **structural** |
> | 2026-12-10 | Status Planned → InProgress: the command and a first SubQ replay exist (TASK-35, TASK-36). The Jev call and a replay on labels made by a person remain. | **structural** |
