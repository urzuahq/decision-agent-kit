---
Stable-Id: 01M7KN16W9G6V6ZG3N624W0JXK
Status: Done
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

- A compaction in a live session writes the record — evidence: code:docs/evidence/TASK-9/live-compactions.jsonl
- The harness compaction is unchanged: the hook returns the engine's own result and works out the list after it — evidence: test:tests/compaction-hook.test.ts

## Plan

- [x] Add the feature under `src/features`.
- [x] Hook the compaction event in shadow mode.

## Evidence

Run on 2026-11-28 for #51 (the list) and #52 (the hook, merged as 1dc0801), against its head 853854a, with Claude Code 2.1.329 in non-interactive mode (`claude -p`), the plugin loaded with `--plugin-dir`, in a scratch repository: one session without a provider key and one with the SubQ key, each asked for a small edit, then `/compact` on the same session; the second session did a second edit and compacted again from a new `--resume` process.

- All three compactions completed as usual (about 39,000-40,000 tokens down to 8,500-8,750) and each wrote a `compaction` ledger entry (`docs/evidence/TASK-9/live-compactions.jsonl`, the scratch path replaced).
- Without a key: source `rules`, nothing sent, 2 ms.
- With the key: source `model`, 269 and 1,130 input tokens, 353 and 350 ms, well inside the 5-second timeout and the size ADR-6 sets.
- The second compaction in the keyed session left out the previous summary (`leftOut: 1`), read from the ledger by fingerprint across processes.
- The edited file was protected and listed each time. The harness's own summary held its full path in the keyed session and not in the keyless one; the kit does not change the summary in shadow mode.
- The model kept none of the unprotected candidates (0 of 1, then 0 of 9), so no listed name carries a probability.
- The rules-only list also held `successfully.`: the name rule then kept a sentence-ending full stop. #54 dropped it.

Status set to Done by the maintainer's page decision #129 (2026-11-28). The live runs did not compare against a session without the plugin; the second acceptance check rests on the hook test and on each compaction completing as usual.

Not covered: a compaction in a long real session; a listed name with a model probability; whether the model's list beats rules alone, which is TASK-25.
