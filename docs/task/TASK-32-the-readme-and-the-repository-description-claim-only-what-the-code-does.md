---
Stable-Id: 01M8RC7BG3BD3A9DTWWN9Q7MGY
Status: Open
Kind: bug
Severity: low
Date: 2026-12-01
Author: beauwilliams
---
# 32 — The README and the repository description claim only what the code does

## Outcome

The README and the GitHub repository description claim only what the code and the recorded evidence support, for each harness and decision model.

## Acceptance checks

- The README says Codex has been run live in shadow only, and that `on` is covered by tests and not yet run live. Evidence: `README.md`.
- The repository description says Codex has been run live in shadow only, and that TypeSafe Jev and Levanto Sage are configured but not yet called. Evidence: the repository's description on GitHub.

## Context

Site research relayed by the domain orchestrator on 2026-11-29 found two mismatches. The README called Codex "shadow only", but `cli/hook.ts` accepts `on`; every Codex entry in `docs/evidence` is `shadow`. The description already said Jev and Sage were not yet called, so that part was not a mismatch.

## Plan

- [x] Correct the README's Codex row and setup section.
- [x] Correct the repository description.

## Evidence

Merged in #63 (2c12c1a) on 2026-11-29 (UTC); the description was changed while #63 was open.
