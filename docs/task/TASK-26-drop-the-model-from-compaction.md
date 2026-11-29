---
Stable-Id: 01M8JHS62PMNG66E3SGWBM0AEY
Status: Open
Kind: chore
Milestone: MILE-16
Depends-on: TASK-25
Date: 2026-11-29
Author: beauwilliams
---
# 26 — Drop the model from compaction

## Outcome

Compaction chooses its list by rule only and sends nothing to a decision provider, in every mode, and shadow entries record the summary's length (ADR-12).

## Acceptance checks

- The compaction list is built with no model request, and shadow mode sends nothing. Evidence: `tests/compaction.test.ts`.
- Shadow entries record the summary's length in characters, the baseline ADR-12 uses. Evidence: `tests/compaction-hook.test.ts`.
- SPEC-4 drops the model question from "What is chosen" and says compaction sends nothing to a decision provider. Evidence: `docs/spec/SPEC-4-compaction.md`.

## Plan

- [ ] Remove the asker, the request and the threshold from `src/features/compaction`, keeping the rules list and the ledger entry.
- [ ] Stop the hook from resolving a key for compaction.
- [ ] Update SPEC-4, the README and the setup skill.

## Evidence

None yet.
