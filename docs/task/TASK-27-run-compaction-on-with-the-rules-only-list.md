---
Stable-Id: 01M8JHS6FZGQZJEG1HZDSR5T9X
Status: Done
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

- SPEC-4 describes this route (Modes, what the harness is told, the ledger) before the code lands — evidence: code:docs/spec/SPEC-4-compaction.md
- In `on`, the hook appends the list, names only and at most 2,000 characters, passes the person's instructions, the messages and the trigger through unchanged, falls back to unchanged instructions after 1 second or on an error, and does nothing for `precompute`, compactions with an `agentId` and `disabledPaths` — evidence: test:tests/compaction-hook.test.ts
- `off` behaves as before; `shadow` behaves as before except that its list is cut to 2,000 characters (SPEC-4); and `on` alternates with shadow, the slot kept per machine — evidence: test:tests/compaction-hook.test.ts
- `/decisions bad compaction` labels the session's last compaction that applied the list, and `/decisions` shows the trial's counts from the machine's trial file and any ADR-12 stop criterion reached — evidence: test:tests/compaction-hook.test.ts
- A live `on` compaction after a `/compact` with the person's own text keeps that text in the instructions, completes, and writes an entry with the summary's length, whether instructions were given and whether they passed through intact — evidence: code:docs/evidence/TASK-27/live-on-compactions.txt

## Plan

- [x] Update SPEC-4 first.
- [x] Add `on`, the alternation and the fallback to the hook, and the ledger fields.
- [x] Add the `bad compaction` label and the trial lines to `/decisions`.

## Evidence

SPEC-4 gained the `on` route in #67, the hook and its tests landed in #70, and the key scrub (TASK-29) in #68.

Run live on 2026-12-10 at commit fdd54f1 in Claude Code 2.1.329, plugin loaded with `--plugin-dir`, `compaction: on` and the stop check off (`docs/evidence/TASK-27/live-on-compactions.txt`). One `/compact` with the person's own text ran in the `on` slot and completed. The instructions passed through intact, the summary is 2,941 characters and held the 1 listed name, the next slot is `shadow`, and `/decisions` counted 1 on, 0 shadow, 0 fallbacks.

Not covered: how much the list helps, which is TASK-28.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-29 | Initial record. | **structural** |
> | 2026-12-10 | Acceptance checks linked to their evidence; the live `on` compaction run and recorded. | **structural** |
> | 2026-12-10 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (5 of 5 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
