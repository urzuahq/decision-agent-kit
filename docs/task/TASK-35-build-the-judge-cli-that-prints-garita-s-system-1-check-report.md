---
Stable-Id: 01M9G60KW34105TFX1DZCZ5RTD
Status: Open
Kind: feature
Milestone: MILE-18
Date: 2026-12-10
Author: beauwilliams
---
# 35 — Build the judge CLI that prints garita's System 1 check report

## Outcome

`node cli/judge.ts --base <rev> --head <rev>` collects the change, asks a decision model one question about it and prints one garita check report with a score, a threshold and a pin. When it cannot ask, it says `not-run` and never passes. ADR-15 records the design.

## Acceptance checks

- The command prints one JSON report with `system: 1` and a `verdict` holding the score, the threshold, `pass`, the model, the prompt version and a pin over tree, model, prompt version and policy
- A score under the threshold passes (exit 0) and a score at or above it holds (exit 1)
- A missing key, a provider error, an answer with no probability, and a timeout each give a `not-run` report with no verdict and exit 2
- Secret-looking text in the diff is redacted before the request is sent
- The diff and the path list sent are size-capped, and the report says how much was left out
- A live call on SubQ Snap returns a score
- A live call on Jev returns a score

## Plan

- [x] Write ADR-15.
- [x] Write the pure part under `src/features/judge/`: the question, the score, the change state, the report.
- [x] Write `cli/judge.ts` and its tests with the provider stubbed.
- [ ] Make a live call on each provider once a key is available, and commit the reports under `docs/evidence/TASK-35/` with private text removed.

## Evidence

2026-12-10. The first five checks are met by `cli/judge.ts`, `src/features/judge/` and `tests/judge.test.ts`; their evidence clauses are added when the task and its milestone move to InProgress, which resolved items would otherwise force. No key exists on the machine this was written on, so no live call has been made.
