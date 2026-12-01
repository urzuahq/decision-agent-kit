---
Stable-Id: 01M8STNAXRMAK22N82QM7E5JA6
Status: Planned
Date: 2026-12-01
Author: beauwilliams
Epic: EPIC-4
Depends-on: MILE-10
---
# 17 — The risk gate asks garita for its verdict

## Outcome

When the risk gate can't settle a command from facts in code, it takes the verdict from garita instead of asking a decision model itself, so the harness, CI and pre-commit give one answer for the same command.

garita is the org's risk-classification tool; this repo already declares its classes in `.garita/config.yaml` (TASK-30). The org plan approved on 2026-12-01 makes it the one verdict interface between harnesses and tools. The maintainer, on approving it: "I'm happy with the direction of everything."

EPIC-4 is Paused; this milestone starts when it resumes.

## Done means

- An ADR records the move from the gate's own decision-model questions to garita's verdict, and which checks stay in code (such as the read-only shortcut). Evidence: the ADR, Accepted.
- For a command its code checks don't settle, the gate asks garita and acts on the answer. Evidence: code in `src/features/risk-gate/` and a test that stubs garita.
- When garita errors or runs past the gate's time limit, the gate asks the person (ADR-4). Evidence: a test for each case.
- A live session records garita's verdict for each judged command. Evidence: the ledger, committed under `docs/evidence/MILE-17/` with private text removed (ADR-8).
