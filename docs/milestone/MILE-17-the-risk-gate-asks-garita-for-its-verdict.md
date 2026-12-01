---
Stable-Id: 01M8STNAXRMAK22N82QM7E5JA6
Status: Planned
Date: 2026-12-01
Author: beauwilliams
Epic: EPIC-4
---
# 17 — The risk gate asks garita for its verdict

## Outcome

When the kit's hooks need a risk verdict on a command, they get it from garita instead of judging it themselves, so CI, pre-commit and the harness give the same answer for the same command.

The org plan approved on 2026-12-01 puts garita between the harness and the tools, as the one verdict interface. The maintainer, on approving it: "I'm happy with the direction of everything."

## Done means

- The risk gate's hook calls garita for the verdict and keeps no risk rules of its own. Evidence: code in `src/features/risk-gate/` and a test that stubs garita.
- When garita is unavailable or slow, the gate falls back to the harness's own prompt and never approves a command the harness would have asked about (ADR-4). Evidence: a test for each fallback.
- A live session records garita's verdict for each judged command in the ledger. Evidence: the ledger file.
