---
Stable-Id: 01MAF7EVT21HYTBWZSDF0T7NDB
Status: Open
Kind: feature
Date: 2026-12-22
Author: beauwilliams
---
# 37 — Let the edit judge allow every pin of a release, not only workflow pins

## Outcome

An agent's edit that only moves a pin to one released version is allowed by `dak judge edit` wherever the pin is written, so a person is not asked about it.

Planned and not started. The gain known today is about three pull requests a month, so the maintainer picks when it starts.

## Acceptance checks

- An edit that changes `version:` and `sha256:` inputs together is allowed when the version is a release no older than before and the checksum is the one that release publishes
- A checksum that does not match the release, a checksum changed alone, and a checksum that cannot be looked up each escalate
- A pin in an action file (`ci/actions/<name>/action.yml`) is judged by the same rule as one under `.github/workflows/`
- A garita pin is judged by the same rule as an urzua pin, against garita's own releases
- Every edit that escalates in `tests/judge-edit.test.ts` for a reason other than these three still escalates
- A replay of recorded edits to protected paths reports how many are allowed, and every allowed one is a pin move and nothing else

## Plan

- [ ] File the task that writes the edit judge's spec, and make this task depend on it. The spec settles where the judge gets a release's checksum and garita's released versions: `released_versions` in the `urzua.judge/1` input carries urzua's only.
- [ ] Extend the `ci-pin` rule in `src/features/judge/edit.ts`, one case at a time, each with its escalating counterpart as a test.
- [ ] Replay the recorded edits and commit the counts with private text removed (ADR-8).

## Evidence

2026-12-22. Reported by the urzua maintainers and not re-run here: a replay of one month of real gated edits through `dak judge edit` 0.3.0 allowed none of them, and the rollout is paused. The rule in 0.3.0 reads only files under `.github/workflows/` and only the `urzuahq/urzua` and `urzuahq/urzua-action` pins (`src/features/judge/edit.ts`).
