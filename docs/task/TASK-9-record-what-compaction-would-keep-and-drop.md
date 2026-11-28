---
Stable-Id: 01M7KN16W9G6V6ZG3N624W0JXK
Status: Open
Date: 2026-11-17
Author: beauwilliams
Kind: feature
Milestone: MILE-8
Depends-on: TASK-8
---
# 9 — Record what compaction would keep and drop

## Outcome

When the harness compacts, the ledger gets the list of items the kit would keep and drop, with the probabilities.

## Acceptance checks

- A compaction in a live session writes the record. Evidence: the ledger file.
- The harness compaction is unchanged. Evidence: the session continues as it does without the plugin.

## Plan

- [ ] Add the feature under `src/features`.
- [ ] Hook the compaction event in shadow mode.

## Evidence

Done on 2026-11-28 in #51 (the list) and #52 (the hook, merged as 1dc0801), against its head 853854a, with Claude Code 2.1.329 in non-interactive mode (`claude -p`), the plugin loaded with `--plugin-dir`, in a scratch repository: one session without a provider key and one with the SubQ key, each asked for a small edit, then `/compact` on the same session; the second session did a second edit and compacted again from a new `--resume` process.

- All three compactions completed as usual (about 39,000-40,000 tokens down to 8,500-8,750) and each wrote a `compaction` ledger entry (`docs/evidence/TASK-9/live-compactions.jsonl`, the scratch path replaced).
- Without a key: source `rules`, nothing sent, 2 ms.
- With the key: source `model`, 269 and 1,130 input tokens, 353 and 350 ms, well inside the 5-second timeout and the size ADR-6 sets.
- The second compaction in the keyed session left out the previous summary (`leftOut: 1`), read from the ledger by fingerprint across processes.
- The edited file was protected and listed each time, and the summary contained it whenever the model path ran.
- The rules-only list also held `successfully.`: the name rule then kept a sentence-ending full stop. #54 dropped it.

For the acceptance checks: `docs/evidence/TASK-9/live-compactions.jsonl` (the record) and `tests/compaction-hook.test.ts` (the result passes through unchanged).

Not covered: a compaction in a long real session; whether the model's list beats rules alone, which is TASK-25.
