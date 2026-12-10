---
Stable-Id: 01M9G60MSA1QVV9H8J634NH8GA
Status: Accepted
Date: 2026-12-10
Accepted-on: 2026-12-10
Author: beauwilliams
Deciders: beauwilliams
---
# 15 — The judge check asks one multiple-choice question about a change and scores the chance it needs a person

## Context

garita defines a System 1 check as a tool built with this kit that returns a score from a decision model, judged against a threshold the check declares (garita RFC-3, sections 2 and 4). It runs the check at `ci` and `merge`, in observe mode, so it reports and blocks nothing. The kit has no such tool: its features judge a session turn or a shell command, never a git change.

When the report was designed, garita had no settled shape for a System 1 check's report in its code. RFC-3 section 6 names the keys: a check's entry carries `system` and a `verdict` with `score`, `threshold`, `model`, `tree`, `task` and `receipt`. Section 4 says what a verdict is pinned to: the tree hash, the model, the prompt version, the task, the check's own definition and the risk policy in force. The report here uses those names; the base keys, the check keys (`name`, `kind`, `status`, `duration_ms`, `examined`) and the `commit` and `tree` keys are the agent CLI contract's run profile as garita's schemas show it. Where this record adds a key (`provider`, `prompt_version`, `class`, `pin`, `base`), garita can ignore it.

Change text is private text. ADR-5 redacts everything placed in a request's state, and ADR-8 keeps session content out of committed evidence.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| One `noul` yes/no question | The shape every other feature uses | One probability for one claim; a negated question reads badly for a gate |
| One `choice` question with a "safe" and a "needs a person" option; the score is the probability of "needs a person" | One question, two named options that mirror the gate's two outcomes; the probabilities sum to one | The kit has not used `choice` before; the answer shape is confirmed live on SubQ Snap only |
| Several questions (security, money, tests) combined by code | Each is easier to read and tune | More requests, a combination rule to invent, and no replay yet to say it helps |
| Send the whole diff | Nothing hidden from the model | Large diffs exceed a provider's request limit (Jev's is 64,000 tokens) and carry more secrets out |

## Decision

**The question.** One `choice` question, `merge_without_person`: "Could this change be merged on a green CI run and an agent review alone, with no person looking at it first?" Its options are `safe` and `needs_person`, each with a one-sentence criterion. The state is the change: the declared risk class if given, totals, each path with its added and removed counts, and the diff hunks.

**The score.** The probability the provider gives the `needs_person` option, from the answer's `probabilities`. An answer without a finite probability from 0 to 1 for that option is an error, not a score. The model's `choice` word is not read: the code, not the model, applies the threshold.

**Pass and hold.** `pass` is `score < threshold`. A score equal to the threshold holds. A hold makes the report's status `fail` and exits 1; a pass exits 0.

**How garita calls it.** garita reads a System 1 check from a command that prints one flat JSON object with a `score`, exits 0 whatever the score, and lets garita apply the threshold its own config declares. `judge score --base <rev>` is that form. garita decides from `score` and its own threshold; the `decision`, `threshold` and `pin` printed beside it use the judge's own `--threshold` and may differ. `judge check --base <rev>` prints the full report, with the keys named in the context, and the exit codes above. A hold there sets `blocking: true` and exits 1; that describes the report and is not permission to require `check` in CI or at merge. `judge describe` prints what the tool takes and returns, without a key, a repository or the network. The question, the score and not-run are the same in all of them; `score` exits 2 and prints the not-run report, with no `score` key, when the check is not-run.

**Not-run.** A missing key, a provider error, an answer with no probability, a timeout (30 s), an unresolvable revision, an empty change or a usage error gives status `not-run`, no `verdict`, an `error` and `error_kinds`, and exits 2, as garita's native tools do. It never passes. The key is removed from any message.

**The threshold.** Provisionally 0.5, set with `--threshold`. It is a placeholder. The first replay, SubQ Snap over this repository's 97 merged changes, does not support a threshold: of the 24 changes that decision 2607 keeps with the maintainer, the check missed 10 at 0.3 and 0.5 and 12 at 0.7, with scores of 0.19 or less at 0.5 (`docs/evidence/TASK-36/relabelled-replay.txt`). `judge --replay` writes a report per recorded change and counts, at 0.3, 0.5 and 0.7, how many were let through, how many were held, and, for changes a person labelled, how many that needed a person were let through (missed) and how many that did not were held. The threshold is to be set from that report, and this record amended with the counts. A class that blocks on this check should wait for those counts (garita RFC-3, section 4); until then garita runs it in observe mode.

**What it must not decide.** A change that policy always keeps with a person, such as a release manifest or a record moving to Accepted, is kept by fixed rules outside this check. In this repository those are garita's path classes and urzua's decider gate. A low score never releases one: the replay shows the model passing such changes with confidence.

**What the verdict is pinned to.** `verdict.pin` is `sha256:` and the hash of the tree hash of `head`, the base commit, the provider's model id, the prompt version, the diff caps and the policy (the declared class and the threshold), in that order as JSON. `verdict.tree`, `verdict.model` and `verdict.prompt_version` repeat them. The prompt version, `judge-1`, covers the question, its options and the shape of the state; a test fails when the question, its options or its criteria change without a new version; a change to the state's shape is caught only in review. The base commit is in the pin as well as the tree: the same head on another base is a different diff, so a different question. The diff caps are in it because they change what the model reads. `verdict.task` is null: no task is given to the check. `verdict.receipt` is null: garita writes the receipt. A change to any pinned part makes the pin differ, so a reader of the pin can treat the verdict as stale. garita does not read the pin yet.

**Redaction and the cap.** Each file's diff section passes through `src/core/redact.ts` before it is cut, so a secret is not left half visible, and so do the paths. Each section is cut to 3,000 characters and the diff to 48,000 in all, in git's order; the path list holds 300 paths. The report's `examined` gives the counts redacted and left out. A diff the model sees only in part may be read as needing a person; the criterion for that option says so. The redaction is by pattern and misses secrets with no recognisable shape (ADR-5), so a project that cannot send change text to a provider must not run this check.

**Not decided here.** Whether a class requires this check. That waits for labels from a person and is a later decision of the maintainer. Accepting this record does not let the check block anything.

## Consequences

- garita can run `node cli/judge.ts score --base <rev>` as a System 1 check and apply its own threshold. A person or another tool can run `check` and read one report; its exit code says pass, hold or not-run.
- On the first replay the check missed 10 of 24 changes the maintainer keeps. Its quality on the rest is unknown until a person labels them. The 0.5 threshold and the 3,000 and 48,000 character caps are guesses.
- SubQ Snap answers a `choice` question in the shape ADR-7 describes. Jev has not been called; if its shape differs, the check reports `not-run` and does not pass.
- A change to the question, its options or the state needs a new prompt version, which makes every earlier verdict stale.
- Change text leaves the machine for a provider, redacted by pattern. A diff over the git output limit (64 MB) is `not-run`.
- A replay label, `needs_person`, is an extra field on a replay line; the line shape `{id, base, head}` still works without it.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-10 | Initial record. | **structural** |
> | 2026-12-10 | First SubQ replay recorded: no threshold is supported, and changes policy keeps with a person are found by a rule, not by this check. | **structural** |
> | 2026-12-10 | The `check`, `score` and `describe` forms recorded, as garita reads them; accepting the record does not let the check block. | **structural** |
