# Changelog

Release notes are collected from the `.changeset/` fragments by the release pull request, which
adds them here under the new version (ADR-14).

## Unreleased

## 0.2.0

This release adds one command, the judge. The plugin's stop check and compaction behave as they did
in 0.1.0.

- **Judge a git change.** `cli/judge.ts` asks a decision model whether a change needs a person
  before it merges. It is garita's System 1 check, and it can be run by hand. `--replay <file.jsonl>`
  judges recorded changes and counts how many it lets through and holds at thresholds 0.3, 0.5
  and 0.7.
- **Three ways to call it.** `judge check --base <rev>` prints a garita report and exits 0 for a
  pass, 1 for a hold and 2 when it could not run. `judge score --base <rev>` prints the score garita
  reads from a System 1 check and exits 0 whatever the score, 2 when it cannot score.
  `judge describe` prints what the tool takes and returns, with no key, repository or network.
  `--head` is `HEAD` when left out.
- **Verdicts go stale when they should.** A verdict is pinned to the tree, the base commit, the
  model, the question's version, the diff caps, the class and the threshold.
- **Use it to observe, not to block.** On this repository's 97 merged changes SubQ Snap missed 10 of
  the 24 that policy keeps with a person, at the default threshold of 0.5 (ADR-15). Jev has not been
  called.
- **What leaves the machine.** Each run sends the change's paths and its diff, capped and redacted by
  pattern, to the decision model's provider.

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
