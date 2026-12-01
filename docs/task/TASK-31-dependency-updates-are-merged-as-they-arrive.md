---
Stable-Id: 01M8RC7AWGHFR1XY5CZ1GK0PAB
Status: Open
Kind: chore
Date: 2026-12-01
Author: beauwilliams
---
# 31 — Dependency updates are merged as they arrive

## Outcome

Dependency updates opened by Renovate are merged once their checks pass, so the kit builds on current tools.

## Acceptance checks

- The relayed updates are merged with `make ci` passing. Evidence: #14 and #15.

## Plan

- [x] Merge #14 (typescript-eslint 8.73.0) and #15 (pnpm 12.21.0).

## Evidence

Asked by the maintainer through the domain orchestrator (relayed requests #76 and #77, 2026-11-28 UTC). Merged in #14 (86b4444) and #15 (bfe7de6).
