# Changelog

Release notes are collected from the `.changeset/` fragments by the release pull request, which
adds them here under the new version (ADR-14).

## Unreleased

## 0.3.1

This release stops part of a key being sent to the decision model, and catches more kinds of key.
Compaction, the change judge and the edit judge's model advice use the same scrubber, so they catch
more too. Their rules and questions do not change.

- **Scrub, then cut.** The stop check, the risk gate and the trimmer replace credentials in the whole
  text before they cut it to length. Before this, a key lying across a cut was sent in part.
- **More keys are caught.** The scrubber replaces named values in JSON, on a command line and holding
  quotes or spaces, service tokens, passwords in URLs, and long random strings with no name beside
  them. Commit ids, UUIDs and ULIDs are kept, so a key with the shape of one of those is not caught
  unless a secret-like name stands beside it.
- **Counts and version numbers stay.** A number beside a name such as `max_tokens`, or a version number
  beside a name such as `token`, is no longer replaced. Beside a name with `pass` or `secret` in it,
  both still are.
- **Provider errors are scrubbed first.** The provider's API key is taken out of an error message before
  the message is cut, and an error with an unexpected shape no longer breaks the error report.
- **Long text stays fast.** Every pattern reads text in a time that grows with its length.

## 0.3.0

This release adds a second judge, for an agent's edit to a protected path, and a `dak` command to
call it by. The stop check, compaction and the change judge behave as they did in 0.2.0.

- **Judge an edit to a protected path.** `dak judge edit` (or `node cli/judge.ts edit`) is the judge
  urzua's harness calls before an agent edits a protected path. It reads one `urzua.judge/1` object
  on standard input and prints one verdict. It allows only urzua's own released output and a CI pin
  moved to an exact released urzua version whose tag commit checks out. It escalates everything
  else, including every edit to `.urzua/config*` and `.garita/`.
- **A model never allows.** With a key set, the judge may ask the provider whether the edit is only
  a version update, and adds the answer to an escalation as advice. The verdict stays the rule's.
- **Install a pinned release.** `scripts/install-dak.sh <version> <commit>` clones the tag afresh,
  without the user's git config or `GIT_*` variables, refuses it unless it is that commit and holds
  that version, and links `~/.local/bin/dak`. It needs Node 24 or later and git.
- **Trust stops at the install directory.** An agent that can write to the install directory can
  change the verdict.

## 0.2.0

This release adds one command, the judge, and makes the Codex stop check run on Node 24.0 and 24.1.
The plugin's stop check and compaction otherwise behave as they did in 0.1.0.

- **Judge a git change.** `cli/judge.ts` asks SubQ Snap (the default) or Jev whether a change needs a
  person before it merges. It is garita's System 1 check, and it can be run by hand from a checkout
  of this repository. It needs `SUBQ_API_KEY`, `JEV_API_KEY` or `DECISION_AGENT_KIT_KEY_COMMAND`, and
  it does not support Sage.
- **Three ways to call it.** `node cli/judge.ts check --base <rev>` prints a garita report and exits
  0 for a pass, 1 for a hold and 2 when it could not run. `node cli/judge.ts score --base <rev>`
  prints the score garita reads from a System 1 check and exits 0 whatever the score, 2 when it
  cannot score. `node cli/judge.ts describe` prints what the tool takes and returns, with no key,
  repository or network. `--head` is `HEAD` when left out.
- **Replay recorded changes.** `node cli/judge.ts --replay <file.jsonl>` judges each line and counts
  how many it lets through and holds at thresholds 0.3, 0.5 and 0.7. It exits 0 when every line was
  judged, whatever the scores, and 2 when a line could not be judged or the file holds none.
- **Verdicts go stale when they should.** A verdict is pinned to the tree, the base commit, the
  model, the question's version, the diff caps, the class and the threshold.
- **Use it to observe, not to block.** On this repository's 97 merged changes SubQ Snap missed 10 of
  the 24 that policy keeps with a person, at the default threshold of 0.5 (ADR-15). Jev has not been
  called.
- **Node 24.0 and 24.1.** There the Codex stop check printed nothing and never ran. It now runs.
- **What leaves the machine.** Each run sends the change's paths, line counts and diff, and the risk
  class when one is given, to the decision model's provider. Paths and diff are redacted by pattern,
  and the diff is capped.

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
