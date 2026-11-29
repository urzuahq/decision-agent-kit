---
Stable-Id: 01M8M1QMVVS5HP1A5CRQG6JCAM
Status: Open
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

- With the key in the provider's environment variable and no stop check run yet, a compaction whose messages contain the key records an entry that does not contain it.
- With the key from `apiKeyCommand` and the stop check `shadow` or `on`, but not yet run, the same holds.
- With the stop check `off` and the key in the provider's variable, the same holds.
- A failed or timed-out `apiKeyCommand` still records the entry, the compaction's result is returned without waiting for the command, and a failure is not retried in the same process.
- Resolving the key sends nothing off the machine, and neither the ledger nor any log line contains a synthetic test key, including on a failed command.

## Context

TASK-26 (PR #61, not yet merged) makes compaction scrub the configured `apiKey` and any key the stop check has already read in the process, through `knownSecrets` in `hooks/register.ts`. The stop check caches a key in `cachedKeys` only when it runs, and with `stopCheck: off` it never runs. An independent review of PR #61 found these cases where compaction does not know the key, so only the generic redactor applies:

1. The key comes from the provider's variable or `apiKeyCommand`, and no stop check has run yet in the process.
2. The stop check is `off` and the key comes from the provider's variable or `apiKeyCommand`.
3. A key under 8 characters, which `withSecrets` ignores so that ordinary names are not scrubbed. This one is kept.

`withSecrets` replaces the whole key; a truncated or partial key is not recognised. `cachedKeys` is never invalidated, so a key changed during a session is not scrubbed until the process restarts. A key of another provider is never read and is out of scope.

## Plan

- [ ] Add a resolver that does not throw, reusing `resolveKey` and `readKeyVariable` in the stop check's order (config, then the provider's variable, then `apiKeyCommand`), shared with the stop check so one lookup is in flight per provider. Its result, or its failure, is cached per process. The key goes only into the secrets passed to `shadowCompaction`, never to an asker or a request.
- [ ] Read the provider's variable in every mode. Run `apiKeyCommand` only when the stop check is not `off`, at most once per process, inside the background work with the existing 10-second timeout. With the stop check `off`, a command may prompt (a password manager or keychain), and the person has not asked for any key to be used, so a key that comes only from the command stays covered by the generic redactor alone. That case is stated in SPEC-4.
- [ ] Keep the command's output and errors out of `deps.log` and the ledger.
- [ ] Change the TASK-26 wiring test, which forbids key reads in compaction, to allow the chosen provider's variable and command, and to forbid `http` and any other provider's variable.
- [ ] Add a test for each acceptance check, each failing before the change.
- [ ] Update SPEC-4 and the README, which since TASK-26 say compaction reads no key: compaction resolves the key only to remove it from the list, and never sends it or hands it to anything; with the stop check `shadow` or `on`, it may run `apiKeyCommand` in the background, once per process.

## Evidence

None yet.
