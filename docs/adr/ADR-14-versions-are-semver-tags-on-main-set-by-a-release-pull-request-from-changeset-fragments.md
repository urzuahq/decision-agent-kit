---
Stable-Id: 01M98H0SZZ4RHTP3EC2ECKAD31
Status: Accepted
Date: 2026-12-07
Accepted-on: 2026-12-07
Author: beauwilliams
Deciders: beauwilliams
---
# 14 — Versions are semver tags on main, set by a release pull request from changeset fragments

## Context

MILE-14 asks for a version a person can pin, with notes on what changed. Nothing is tagged yet. `package.json`, `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` each carry `0.1.0`, and nothing keeps them equal. `.claude-plugin/marketplace.json` carries no version.

The kit is a plugin, not a binary: there is nothing to build or attach to a release. `claude plugin marketplace add urzuahq/decision-agent-kit` installs from the default branch, so today every install is whatever `main` holds. `claude plugin marketplace add urzuahq/decision-agent-kit#main` was run on 2026-12-07 (Claude Code 2.1.329) and recorded the marketplace with `ref: main`; the part after `#` is a git ref. A tag ref has not been run, because no tag exists yet.

ADR-13 decides who may merge a release pull request. It does not decide what one contains or how it is made. The org's release standard makes changeset fragments the only release trigger, and its shared changeset gate already exists; its shared workflows that open the release pull request and publish it do not yet exist.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Release by hand: someone edits the three files and writes notes at release time | No new CI | Notes are written from memory; the files drift; the bump is a judgement made late |
| Version and notes from commit messages | No extra files | The org standard says commit messages never decide a version; commits are written for reviewers, not for people who install |
| Version and notes from records (ADRs, tasks) | Records already exist | Records say why, not what changed for a user; many changes have none |
| Changeset fragments in each pull request, collected by a release pull request | The size and the note are written by the author while the change is fresh; matches the org standard and the shared gate | One small file per user-facing pull request |
| No tags; pin by commit | Nothing to do | A commit hash is no name for a release, and carries no notes |

## Decision

**Scheme.** SemVer `MAJOR.MINOR.PATCH`; the tag is `vMAJOR.MINOR.PATCH`. Below 1.0.0, a minor bump is a change to something a user sets or reads (plugin options, environment variables, the ledger format, hook registration); a patch is anything else. When 1.0.0 comes is not decided here.

**Where it lives.** The version is in `package.json`, `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`, and the three are always equal. A test fails when they differ. The marketplace file stays versionless.

**What bumps it.** Only a release pull request changes the version. A pull request that touches a release path (`.claude-plugin/`, `.codex-plugin/`, `cli/`, `hooks/`, `src/`, `skills/`, listed in `.github/release-paths`) adds `.changeset/<name>.md` or carries the `no-changeset` label; the org's changeset gate checks it. A fragment has one line naming `patch`, `minor` or `major`, then a sentence or two a person installing the plugin can act on. The release pull request is opened by an agent as the urzuahq-agents App, takes the largest size among the fragments, sets the three files, deletes the fragments and adds their text to `CHANGELOG.md` under the new version. It merges on the go-ahead ADR-13 requires.

**Release notes.** From the fragments, never from commits or records. The release page body is the `CHANGELOG.md` section for that version, with links to records where a reader wants the reasoning. The first release, `v0.1.0`, has no fragments; its notes are written by hand from the closed milestones.

**The tag and the page.** The tag is an annotated `vX.Y.Z` on the commit the release pull request merges to `main`. A GitHub release of the same name sits on `github.com/urzuahq/decision-agent-kit/releases`, with no attached files. Tags are never moved or deleted. Until the org's shared release workflows exist, the domain that merges the release pull request creates the tag and the release by hand, in the same step, under the release route recorded in orch.

**Pinning.** A user pins by adding the marketplace at a tag: `claude plugin marketplace add urzuahq/decision-agent-kit#v0.1.0`. The README says what an unpinned install is: the head of `main`, which may be ahead of the last release. The tag is for people who want a named version; no one is moved onto one.

## Consequences

- A user-facing pull request carries a fragment, and a release pull request is a mechanical collection of them.
- Between releases `main` carries the last released number while holding newer code. The number names a release, not the head.
- Work this record needs and does not do: a test that the three versions match, the changeset job and `.github/release-paths` (both under protected paths, so the maintainer reviews them), `CHANGELOG.md`, the README's pin instructions, and a tag ruleset on `v*` that blocks update and deletion.
- **TODO:** a tag ref has not been run through `claude plugin marketplace add`; the first release is the check, and its output is the MILE-14 evidence.
- **TODO:** the Codex form for pinning a marketplace to a ref has not been checked; Codex is not installed on the machine that wrote this record.
- **TODO:** when the org's shared prepare and publish workflows exist, adopting them replaces the by-hand tag and release step, and this record is revised.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-07 | Initial record, proposed by an agent at the maintainer's request to deliver MILE-14. | **structural** |
