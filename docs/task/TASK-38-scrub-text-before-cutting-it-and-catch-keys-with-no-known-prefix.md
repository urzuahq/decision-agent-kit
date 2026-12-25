---
Stable-Id: 01MANBRZPQ6R0JF2FT0C30JF3K
Status: Done
Kind: bug
Severity: high
Date: 2026-12-25
Author: beauwilliams
---
# 38 — Scrub text before cutting it and catch keys with no known prefix

## Outcome

A key in a session is replaced before anything is sent to a decision model, even when it lies across the point where a long text is cut, sits in JSON, or has no known prefix.

## Acceptance checks

- A key that lies across a cut leaves no part of itself in what the stop check, the trimmer or the risk gate sends, or in the stop check's finding — evidence: test:tests/stop-check.test.ts, test:tests/trim.test.ts, test:tests/risk-gate.test.ts
- A value of 8 characters or more beside a secret-like name is replaced in JSON, in JSON inside a string, in a header, in a flag and in a query string, also when it holds quotes or spaces — evidence: test:tests/redact.test.ts
- A random string of 32 or more letters and digits is replaced with no name beside it, but for a few in a hundred at the shortest length — evidence: test:tests/redact.test.ts
- A 40-character commit id, a UUID and a ULID are kept, alone or inside a longer name, and so is a long test name — evidence: test:tests/redact.test.ts
- Text made to slow the patterns down is scrubbed in under a second — evidence: test:tests/redact.test.ts
- The README says what is not caught — evidence: code:README.md
- The change is in a tagged release — evidence: code:CHANGELOG.md

## Context

The stop check, the trimmer and the risk gate cut each text to its limit and then scrubbed it. A key across the cut was sent as two pieces that no longer matched its pattern. The change judge already scrubbed first. The patterns also missed a quoted JSON name, a value after a flag, and any key whose format the list does not name.

A UUID or a short hex string with no name beside it is left alone: session, commit and record ids have the same shape, and the model needs them.

## Plan

- [x] Scrub the whole text, then cut it, in all three features.
- [x] Add the JSON, flag, service-token and random-string patterns.
- [x] Make every pattern read long text in a time that grows with its length. Three took seconds on hostile text of 100,000 characters or more.
- [x] Scrub the trimmer's output before it is split into blocks, and take the provider key out of an API error before that is cut.
- [x] Release it.

## Evidence

- The tests of a key across a cut in `tests/stop-check.test.ts`, `tests/trim.test.ts` and `tests/risk-gate.test.ts` fail with the features as they were on 38b629a and pass with this change.
- 20,000 generated strings of each kind and length: of random strings mixing cases and digits, 3 to 6% are missed at 32 characters, about 2% at 40 and under 1% at 50. Of upper-case base32 strings, 7% are missed at 32 and 3% at 50.
- 400,000 generated texts scrubbed by this change and by 38b629a: about 10 leave in a value that the old patterns took out, each where a known key format runs into the name before `=`. The texts held no counts or version numbers, which are now kept beside a name such as `tokens`.
- On this repository's tracked files, the only runs the random-string rule replaces are package integrity hashes in the lockfile.
- Two megabytes of ordinary text take about 150 ms.
- 400,000 generated texts of whole, unfinished and adjacent private keys mixed with named values: none leave in a value the old patterns took out.
- 12,000 random repeating units, 100,000 characters each: the slowest took about a tenth of a second.
- Released in [v0.3.1](https://github.com/urzuahq/decision-agent-kit/releases/tag/v0.3.1), tagged on ec68613.
