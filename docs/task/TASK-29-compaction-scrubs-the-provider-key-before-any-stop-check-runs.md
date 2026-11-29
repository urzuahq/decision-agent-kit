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

A provider key that appears in a conversation never reaches the compaction list or the ledger, wherever the key comes from and whether or not a stop check has run in the process.

## Acceptance checks

- With the key in the provider's environment variable and no stop check run yet, a compaction whose messages contain the key records no part of it.
- With the key from `apiKeyCommand` and no stop check run yet, the same holds.
- With the stop check `off`, both of the above hold.
- Resolving the key for scrubbing sends nothing off the machine, and the key is never written to the ledger, a log line or a test fixture.

## Context

Since TASK-26, compaction scrubs the configured `apiKey` and any key the stop check has already read in the process (`knownSecrets` in `hooks/register.ts`). An independent review of PR #61 found three cases where the key is not known to compaction and only the generic redactor applies:

1. The key comes from the provider's environment variable or `apiKeyCommand`, and no stop check has run yet in the process, so the cache is empty.
2. The stop check is `off` and the key comes from the environment variable or `apiKeyCommand`; the cache is never filled.
3. A key under 8 characters, which `withSecrets` ignores by design. This one is kept: shorter strings would scrub ordinary names.

A key of another provider is never read and stays out of scope.

## Plan

- [ ] Resolve the chosen provider's key for scrubbing only, through the same `resolveKey` order the stop check uses (config, then the provider's variable, then `apiKeyCommand`), cached per provider as now, and never passed to an asker or sent.
- [ ] Run `apiKeyCommand` off the compaction's path, inside the background work, with the existing 10-second timeout; on failure or timeout, record the entry with the secrets known so far.
- [ ] Update the wiring test, which forbids key reads in compaction, to allow the chosen provider's variable and command and to forbid `http`.
- [ ] Add tests for cases 1 and 2, each failing before the change.
- [ ] Update SPEC-4 and the README: compaction may read the key to remove it, and sends nothing.

## Evidence

None yet.
