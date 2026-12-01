---
Stable-Id: 01M8RC7AWGHFR1XY5CZ1GK0PAB
Status: Done
Kind: chore
Date: 2026-12-01
Author: beauwilliams
---
# 31 — Dependency updates are merged as they arrive

## Outcome

Dependency updates opened by Renovate are merged once their checks pass, so the kit builds on current tools.

## Acceptance checks

- The relayed updates are merged with `make ci` passing — evidence: code:docs/evidence/TASK-31/merged-updates.txt

## Plan

- [x] Merge #14 (typescript-eslint 8.73.0) and #15 (pnpm 12.21.0).

## Evidence

Done confirmed by the maintainer's page decision 521 (2026-12-01).

Asked by the maintainer through the domain orchestrator (relayed requests #76 and #77, 2026-11-28 UTC). Merged in #14 (86b4444) and #15 (bfe7de6).

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-01 | Initial record. | **structural** |
> | 2026-12-01 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (1 of 1 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
