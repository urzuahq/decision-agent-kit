---
Stable-Id: 01M9G60KW34105TFX1DZCZ5RTD
Status: InProgress
Kind: feature
Milestone: MILE-18
Date: 2026-12-10
Author: beauwilliams
---
# 35 — Build the judge CLI that prints garita's System 1 check report

## Outcome

`node cli/judge.ts --base <rev> --head <rev>` collects the change, asks a decision model one question about it and prints one garita check report with a score, a threshold and a pin. When it cannot ask, it says `not-run` and never passes. ADR-15 records the design.

## Acceptance checks

- The command prints one JSON report with `system: 1` and a `verdict` holding the score, the threshold, `pass`, the model, the prompt version and a pin over tree, model, prompt version and policy — evidence: test:tests/judge.test.ts
- A score under the threshold passes (exit 0) and a score at or above it holds (exit 1) — evidence: test:tests/judge.test.ts
- A missing key, a provider error, an answer with no probability, and a timeout each give a `not-run` report with no verdict and exit 2 — evidence: test:tests/judge.test.ts
- Secret-looking text in the diff is redacted before the request is sent — evidence: test:tests/judge.test.ts
- The diff and the path list sent are size-capped, and the report says how much was left out — evidence: test:tests/judge.test.ts
- A live call on SubQ Snap returns a score — evidence: code:docs/evidence/TASK-36/replay-output.jsonl
- A live call on Jev returns a score

## Plan

- [x] Write ADR-15.
- [x] Write the pure part under `src/features/judge/`: the question, the score, the change state, the report.
- [x] Write `cli/judge.ts` and its tests with the provider stubbed.
- [x] Make a live call on SubQ Snap.
- [ ] Make a live call on Jev once a key is available.

## Evidence

2026-12-10. `cli/judge.ts` landed in #99, and #100 added the base commit and the diff caps to the pin. SubQ Snap answered live for all 97 changes of the first replay, with no `not-run`.

Not covered: Jev has not been called. The maintainer parked it until a key arrives.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-10 | Initial record. | **structural** |
> | 2026-12-10 | Checks met by the tests and the live SubQ replay linked to their evidence. | **structural** |
> | 2026-12-10 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (6 of 7 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `InProgress`. | **structural** |
