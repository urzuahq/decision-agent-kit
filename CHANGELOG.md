# Changelog

Release notes are collected from the `.changeset/` fragments by the release pull request, which
adds them here under the new version (ADR-14).

## Unreleased

## 0.1.0

The first tagged release. Its notes are written by hand from the closed milestones (ADR-14); later
releases collect them from `.changeset/` fragments.

- **Stop check (Claude Code and Codex).** At the end of each turn the kit reads which files changed
  and which checks ran after the last edit, settles what it can with rules, and asks a decision
  model only about what is left. It runs in shadow by default: it records its verdict and blocks
  nothing (MILE-1, MILE-5).
- **Codex adapter.** A command-line adapter collects the session from Codex command hooks and runs
  the same checks; it has been run live in shadow with `codex exec` (MILE-5).
- **Compaction.** In Claude Code, compaction records in shadow what it would keep verbatim, and
  `compaction: on` is an opt-in trial that steers the summary with a rules-only list (MILE-8,
  SPEC-4).
- **Decision models.** SubQ Snap is the default. TypeSafe Jev and Levanto Sage are configured from
  their documentation and not yet called.
- **Install.** The repository is a plugin marketplace:
  `claude plugin marketplace add urzuahq/decision-agent-kit`, then
  `claude plugin install decision-agent-kit@decision-agent-kit`. Pin this release with
  `#v0.1.0` (MILE-12).
- **Parked.** Trimming tool output and the risk gate were measured and switched off; they are not
  wired into any harness (SPEC-2, SPEC-3).
