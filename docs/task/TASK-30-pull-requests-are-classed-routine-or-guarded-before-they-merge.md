---
Stable-Id: 01M8RC7ABY3G4CJDVNVE8TJSRD
Status: Done
Kind: chore
Date: 2026-12-01
Author: beauwilliams
---
# 30 — Pull requests are classed routine or guarded before they merge

## Outcome

Every pull request is classed `routine` or `guarded` by the paths it touches, so an agent merges routine changes after an independent review and sends guarded ones to the maintainer.

## Acceptance checks

- `.garita/config.yaml` declares both classes and the paths each covers — evidence: code:.garita/config.yaml

## Plan

- [x] Declare the classes and path rules in `.garita/config.yaml`.

## Evidence

Done confirmed by the maintainer's page decision 521 (2026-12-01).

Asked by the maintainer through the domain orchestrator (relayed request #82, 2026-11-28). Merged in #50 (c772cb8) on 2026-11-28 (UTC).

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-01 | Initial record. | **structural** |
> | 2026-12-01 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (1 of 1 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
