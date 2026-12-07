---
Stable-Id: 01M7KN1888ZF2CNG593TCGCCVK
Status: Done
Date: 2026-11-17
Author: beauwilliams
Kind: chore
Milestone: MILE-12
---
# 12 — Add a marketplace manifest and an install line

## Outcome

The repository can be added as a plugin marketplace and the README gives the install command.

## Acceptance checks

- The install command works on a clean profile — evidence: code:docs/evidence/TASK-12/install.txt
- The plugin has an icon and `claude plugin validate` no longer warns about one — evidence: code:docs/evidence/TASK-12/validate.txt

## Plan

- [x] Add the marketplace manifest.
- [x] Add an icon.
- [x] Add the install line to the README.

## Evidence

2026-12-07, branch `task-12-marketplace-manifest-install`, run on top of `69fea99`.

- `.claude-plugin/marketplace.json` was already on `main`; it gains a `metadata.description`, which `claude plugin validate` had warned was missing.
- `.claude-plugin/icon.png` (512 by 512, 10 KB) is set as `icon` in `.claude-plugin/plugin.json`. `claude plugin validate .` on Claude Code 2.1.329 no longer reports `ICON_MISSING` or the missing marketplace description (`docs/evidence/TASK-12/validate.txt`, before and after). It still reports a root `CLAUDE.md` warning and type errors in the hook and test files; neither is part of this task.
- On an empty `HOME` and `CLAUDE_CONFIG_DIR`, `claude plugin marketplace add` and `claude plugin install decision-agent-kit@decision-agent-kit` succeed from a local path and from `urzuahq/decision-agent-kit` on GitHub (`docs/evidence/TASK-12/install.txt`). The hooks were not run from the installed copy.
- The README's Claude Code setup gives `/plugin marketplace add urzuahq/decision-agent-kit` and the install command.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-17 | Initial record. | **structural** |
> | 2026-12-07 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (2 of 2 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
