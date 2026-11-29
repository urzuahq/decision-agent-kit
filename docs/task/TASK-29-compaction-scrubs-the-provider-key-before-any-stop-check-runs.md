---
Stable-Id: 01M8M1QMVVS5HP1A5CRQG6JCAM
Status: Done
Kind: bug
Severity: medium
Milestone: MILE-16
Depends-on: TASK-26
Date: 2026-11-29
Author: beauwilliams
---
# 29 — Compaction scrubs the provider key before any stop check runs

## Outcome

A provider key of 8 characters or more that appears in a conversation is replaced in the compaction list and the ledger, whether it comes from config, the provider's variable or `apiKeyCommand`, and whether or not a stop check has run in the process.

## Acceptance checks

- With the key in the provider's environment variable and no stop check run yet, a compaction whose messages contain the key records an entry that does not contain it — evidence: test:tests/compaction-hook.test.ts
- With the key from `apiKeyCommand` and the stop check `shadow` or `on`, but not yet run, the same holds — evidence: test:tests/compaction-hook.test.ts
- With the stop check `off` and the key in the provider's variable, the same holds — evidence: test:tests/compaction-hook.test.ts
- A failed or timed-out `apiKeyCommand` still records the entry, the compaction's result is returned without waiting for the command, and a failure is not retried in the same process — evidence: test:tests/compaction-hook.test.ts
- Resolving the key sends nothing off the machine, and neither the ledger nor any log line contains a synthetic test key, including on a failed command — evidence: test:tests/compaction-hook.test.ts

## Context

Before TASK-29, TASK-26 (#61) made compaction scrub the configured `apiKey` and any key the stop check has already read in the process, through `knownSecrets` in `hooks/register.ts`. The stop check cached a key in `cachedKeys` only when it ran, and with `stopCheck: off` it never ran. An independent review of PR #61 found these cases where compaction did not know the key, so only the generic redactor applied:

1. The key comes from the provider's variable or `apiKeyCommand`, and no stop check has run yet in the process.
2. The stop check is `off` and the key comes from the provider's variable or `apiKeyCommand`.
3. A key under 8 characters, which `withSecrets` ignores so that ordinary names are not scrubbed. This one is kept.

`withSecrets` replaces the whole key; a truncated or partial key is not recognised. A found key is never invalidated, so a key changed during a session is not scrubbed until the process restarts. A key of another provider is never read and is out of scope.

## Plan

- [x] Add a resolver that does not throw, reusing `resolveKey` and `readKeyVariable` in the stop check's order (config, then the provider's variable, then `apiKeyCommand`), shared with the stop check so one lookup is in flight per provider. Its result, or its failure, is cached per process. The key goes only into the secrets passed to `shadowCompaction`, never to an asker or a request.
- [x] Read the provider's variable in every mode. Run `apiKeyCommand` only when the stop check is not `off`, at most once per process, inside the background work with the existing 10-second timeout. With the stop check `off`, a command may prompt (a password manager or keychain), and the person has not asked for any key to be used, so a key that comes only from the command stays covered by the generic redactor alone. That case is stated in SPEC-4.
- [x] Keep the command's output and errors out of `deps.log` and the ledger.
- [x] Change the TASK-26 wiring test, which forbids key reads in compaction, to allow the chosen provider's variable and command, and to forbid `http` and any other provider's variable.
- [x] Add a test for each acceptance check, each failing before the change.
- [x] Update SPEC-4 and the README, which since TASK-26 say compaction reads no key: compaction resolves the key only to remove it from the list, and never sends it or hands it to anything; with the stop check `shadow` or `on`, it may run `apiKeyCommand` in the background, once per process.

## Evidence

Status set to Done by the maintainer's page decision 426 (2026-11-29).

Merged in #68 (ef94c1f) on 2026-11-29, by central for the maintainer.

- `lookupKey` and `cachedLookup` in `hooks/register.ts` share one lookup per provider with the stop check. Compaction calls it with `retryFailure` false and the command allowed only when `stopCheck` is not `off`, inside the background work, and never sees an error; the stop check retries a failed lookup on its next turn and keeps a thrown error's own message as its skip reason.
- `tests/compaction-hook.test.ts`, one test per acceptance check, each failing on main before the change: the provider variable's key with no stop check run; the command's key with the stop check `shadow` or `on`; the variable's key with the stop check `off`, without the command; a failed or timed-out command recorded without waiting and not retried; nothing sent and the synthetic key absent from the ledger and the log, on a failed command too. Two more cover the stop check: it retries after a failed command, and it records a thrown command error as its own skip reason.
- On main at ef94c1f, `pnpm exec vitest run tests/compaction-hook.test.ts tests/compaction.test.ts`: 2 files, 46 tests passed.
- SPEC-4 0.5 ("What leaves the machine") and the README say compaction resolves the key only to remove it, never sends it or hands it to anything, may run `apiKeyCommand` once per process by compaction with the stop check `shadow` or `on`, and leaves a command-only key to the generic redactor with the stop check `off`.
- Reviewed by two independent subagents that did not write or direct the change; the first found a lost error message in the stop check, fixed before merge.
