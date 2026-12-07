---
Stable-Id: 01M991G9NPPAS8SJ29F5VJXEBB
Status: Done
Kind: chore
Milestone: MILE-14
Date: 2026-12-07
Author: beauwilliams
---
# 34 — Keep the version in sync and add the changelog and pin line

## Outcome

The three version fields cannot drift apart unnoticed, the repository has a changelog that says where release notes come from, and the README shows how to pin a release.

## Acceptance checks

- A test fails when the versions in `package.json`, `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` differ — evidence: test:tests/version-sync.test.ts
- `CHANGELOG.md` has an `## Unreleased` heading and says release notes come from `.changeset/` fragments, with no v0.1.0 section — evidence: code:CHANGELOG.md
- The README's Claude Code setup gives the pin line, says an unpinned install follows the head of `main`, and says no release is tagged yet — evidence: code:README.md

## Plan

- [x] Add the version test.
- [x] Add `CHANGELOG.md`.
- [x] Add the pin line to the README.

## Evidence

2026-12-07. The changeset CI job, `.github/release-paths` and the tag ruleset are under protected paths and are left to the maintainer (ADR-14).

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-07 | Initial record. | **structural** |
> | 2026-12-07 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (3 of 3 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
