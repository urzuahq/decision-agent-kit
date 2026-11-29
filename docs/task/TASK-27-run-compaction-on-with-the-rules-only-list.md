---
Stable-Id: 01M8JHS6FZGQZJEG1HZDSR5T9X
Status: Open
Kind: feature
Milestone: MILE-9
Depends-on: TASK-26, ADR-12
Date: 2026-11-29
Author: beauwilliams
---
# 27 — Run compaction on with the rules-only list

## Outcome

With `compaction: on`, each Claude Code compaction's summarizer is told to keep the rules-only list word for word, after any instructions the person gave, and the ledger records what the summary kept.

## Acceptance checks

- In `on`, the hook appends the list to the summarizer's instructions and passes the person's instructions, the messages and the trigger through unchanged. Evidence: `tests/compaction-hook.test.ts`.
- A live `on` compaction completes and writes a ledger entry with the mode, the listed count, how many listed names the summary holds, the summary's length and whether the person gave instructions. Evidence: `docs/evidence/TASK-27/live-on-compactions.jsonl`.
- `off` and `shadow` behave as before. Evidence: `tests/compaction-hook.test.ts`.

## Plan

- [ ] Starts only after ADR-12 is Accepted.
- [ ] Add `on` to the `compaction` setting and the hook.
- [ ] Add the ledger fields ADR-12's criteria need.

## Evidence

None yet.
