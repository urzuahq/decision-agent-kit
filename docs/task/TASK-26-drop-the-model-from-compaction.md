---
Stable-Id: 01M8JHS62PMNG66E3SGWBM0AEY
Status: Done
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

- The compaction list is built with no model request, and shadow mode sends nothing — evidence: test:tests/compaction-hook.test.ts
- Shadow entries record the summary's length in characters, the baseline ADR-12 uses — evidence: test:tests/compaction-hook.test.ts
- SPEC-4 drops the model question from "What is chosen" and says compaction sends nothing to a decision provider — evidence: code:docs/spec/SPEC-4-compaction.md

## Plan

- [x] Remove the asker, the request and the threshold from `src/features/compaction`, keeping the rules list and the ledger entry.
- [x] Stop the hook from resolving a key for compaction.
- [x] Update SPEC-4, the README and the setup skill.

## Evidence

Status set to Done by the maintainer's page decision 426 (2026-11-29).

Merged in #61 (866d43d) on 2026-11-29 by the maintainer.

- `buildCompactionList` and `shadowCompaction` in `src/features/compaction/compaction.ts` are synchronous and take no asker; the hook resolves no key for compaction and the replay's `--ask` is gone. `tests/compaction-hook.test.ts` runs the registered `session.compact` handler with a fake engine whose HTTP, process, clock and `*_API_KEY` reads throw, and the entry is still written.
- Entries carry `summaryChars`, tested in `tests/compaction-hook.test.ts` and `tests/compaction.test.ts`.
- SPEC-4 0.4 drops the model from "What is chosen" and says nothing goes to a decision provider in any mode; the README says the same. The setup skill lists `compaction` as `off` or `shadow` and says nothing about a model or key for it, so it needed no change.
- The list scrubs the configured `apiKey` and any key the stop check already read; a key from the provider's variable or `apiKeyCommand` before any stop check runs is TASK-29.
- On main at 940583e, `pnpm exec vitest run tests/compaction.test.ts tests/compaction-hook.test.ts tests/compaction-replay.test.ts`: 3 files, 57 tests passed.
- Reviewed independently by two subagents that did not write the change, and by CodeRabbit, which found the configured-key gap fixed before merge.
