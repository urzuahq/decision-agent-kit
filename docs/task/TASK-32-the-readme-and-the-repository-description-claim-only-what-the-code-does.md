---
Stable-Id: 01M8RC7BG3BD3A9DTWWN9Q7MGY
Status: Done
Kind: bug
Severity: low
Date: 2026-12-01
Author: beauwilliams
---
# 32 — The README and the repository description claim only what the code does

## Outcome

The README and the GitHub repository description claim only what the code and the recorded evidence support, for each harness and decision model.

## Acceptance checks

- The README says Codex has been run live in shadow only, and that `on` is covered by tests and not yet run live — evidence: code:README.md
- The repository description says Codex has been run live in shadow only, and that TypeSafe Jev and Levanto Sage are configured but not yet called — waived: manual-observation -- the description, read with `gh repo view urzuahq/decision-agent-kit` on 2026-12-01, says so; it is not a file in the repository

## Context

Site research relayed by the domain orchestrator on 2026-11-29 found two mismatches. The README called Codex "shadow only", but `cli/hook.ts` accepts `on`; every Codex entry in `docs/evidence` is `shadow`. The description already said Jev and Sage were not yet called, so that part was not a mismatch.

## Plan

- [x] Correct the README's Codex row and setup section.
- [x] Correct the repository description.

## Evidence

Done confirmed by the maintainer's page decision 521 (2026-12-01).

Merged in #63 (2c12c1a) on 2026-11-29 (UTC); the description was changed while #63 was open.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-01 | Initial record. | **structural** |
> | 2026-12-01 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (1 of 2 items resolved, 1 waived) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
