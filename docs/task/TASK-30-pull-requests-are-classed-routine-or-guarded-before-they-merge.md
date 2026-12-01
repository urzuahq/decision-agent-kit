---
Stable-Id: 01M8RC7ABY3G4CJDVNVE8TJSRD
Status: Open
Kind: chore
Date: 2026-12-01
Author: beauwilliams
---
# 30 — Pull requests are classed routine or guarded before they merge

## Outcome

Every pull request is classed `routine` or `guarded` by the paths it touches, so an agent merges routine changes after an independent review and sends guarded ones to the maintainer.

## Acceptance checks

- `.garita/config.yaml` declares both classes and the paths each covers; a path no rule matches is guarded. Evidence: `.garita/config.yaml`.

## Plan

- [x] Declare the classes and path rules in `.garita/config.yaml`.

## Evidence

Asked by the maintainer through the domain orchestrator (relayed request #82, 2026-11-28). Merged in #50 (c772cb8) on 2026-11-28.
