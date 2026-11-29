---
Stable-Id: 01M8JHS6FZGQZJEG1HZDSR5T9X
Status: Open
Kind: feature
Milestone: MILE-16
Depends-on: TASK-26, ADR-12
Date: 2026-11-29
Author: beauwilliams
---
# 27 — Run compaction on with the rules-only list

## Outcome

With `compaction: on`, Claude Code compactions alternate: one tells the summarizer to keep the rules-only list word for word, after any instructions the person gave, and the next runs in shadow. The ledger records what each summary kept, and `/decisions` shows the trial's state (ADR-12).

## Acceptance checks

- SPEC-4 describes this route (Modes, what the harness is told, the ledger) before the code lands. Evidence: `docs/spec/SPEC-4-compaction.md`.
- In `on`, the hook appends the list, names only and at most 2,000 characters, passes the person's instructions, the messages and the trigger through unchanged, falls back to unchanged instructions after 1 second or on an error, and does nothing for `precompute`, compactions with an `agentId` and `disabledPaths`. Evidence: `tests/compaction-hook.test.ts`.
- `off` behaves as before; `shadow` behaves as before except that its list is cut to 2,000 characters (SPEC-4); and `on` alternates with shadow, the slot kept per machine. Evidence: `tests/compaction-hook.test.ts`.
- `/decisions bad compaction` labels the session's last compaction that applied the list, and `/decisions` shows the trial's counts from the machine's trial file and any ADR-12 stop criterion reached. Evidence: `tests/compaction-hook.test.ts`.
- A live `on` compaction after a `/compact` with the person's own text keeps that text in the instructions, completes, and writes an entry with the summary's length, whether instructions were given and whether they passed through intact. Evidence: `docs/evidence/TASK-27/live-on-compactions.txt`, counts only.

## Plan

- [ ] Update SPEC-4 first.
- [ ] Add `on`, the alternation and the fallback to the hook, and the ledger fields.
- [ ] Add the `bad compaction` label and the trial lines to `/decisions`.

## Evidence

None yet.
