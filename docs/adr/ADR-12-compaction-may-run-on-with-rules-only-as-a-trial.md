---
Stable-Id: 01M8JHS5N4NM66QAZCGQ17GEJ0
Status: Proposed
Date: 2026-11-29
Author: beauwilliams
Deciders: beauwilliams
---
# 12 — Compaction may run on with rules only, as a trial

## Context

ADR-6 decided that compaction is built in shadow mode only, and that its default stays `shadow` until a record cites replay evidence for changing it. SPEC-4 says what that replay must measure, and TASK-25 ran it over the maintainer's recorded sessions (`docs/evidence/TASK-25/compaction-replay-report.txt`).

At 9 real compactions, of the 722 names the agent used afterwards:

- the harness's own summary held 29%;
- the rules-only list held 23%, and the model's list 1%;
- the summary and the rules-only list together hold at most 42%, if the summarizer keeps every listed name.

The model said yes to almost no candidate, so it adds nothing over rules, and SPEC-4 already says `on` then uses rules only. The 42% is an upper bound. Whether a summarizer told to keep the listed names actually keeps them, and what the longer instructions do to the summary, cannot be measured from recorded sessions. Only live compactions can show it.

Claude Code's plugin `session.compact` event carries the summarizer's `instructions` and lets a hook pass on a changed copy (`next({ ...e, instructions })`, `.claude-plugin/types/claude-code/index.d.ts`), separately from the messages being summarized. No live session has yet confirmed that a person's own `/compact` text survives when a hook adds to it.

The 9 recorded summaries are 12,642 to 24,737 characters long, with a median of 15,998 (`docs/evidence/TASK-8/native-compaction-losses.txt`).

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Stay in shadow | Nothing changes for anyone | The 42% upper bound is never tested |
| Rules-only `on` for everyone | Largest sample | Unmeasured effect on every user's summaries |
| Rules-only `on` as an opt-in trial in the maintainer's sessions, alternating with shadow | Tests the one variant with a gain, against a same-period baseline, with nothing sent to a decision provider | Small sample, one person's work, twice as long to collect |
| Park compaction, as trimming was (MILE-7) | No further cost | Leaves the measured gap unaddressed |

## Decision

This amends ADR-6's "Compaction is built in shadow mode only" for the trial below. ADR-6 stands otherwise.

Compaction may run `on` with the rules-only list, as a trial:

- The model is dropped from compaction. The list comes from rules only, and compaction sends nothing to a decision provider in any mode. In `on`, the list reaches the harness's own summarizer as part of its instructions; that model already reads the whole conversation.
- `on` is opt-in through the `compaction` setting, documented as a trial. The default stays `shadow`. The trial is run in the maintainer's sessions.
- In the trial, compactions alternate: one `on`, the next `shadow`, counted per machine, so that shadow compactions in the same period are the baseline.

In `on`, the hook:

- appends the list to the summarizer's instructions, after any the person gave with `/compact`, and passes the person's text, the messages and the trigger through unchanged;
- never skips or blocks a compaction, and never changes which messages are summarized;
- passes the instructions through unchanged if the list is not ready within 1 second or fails;
- does nothing for `precompute` compactions, subagents' and forks' own compactions, and directories in `disabledPaths`;
- leaves out of the list any name of 20 or more characters with no `/`, `.`, `_` or `-`, so a secret the redactor misses is not pinned word for word.

Measured over the trial's `on` compactions in total, unless a criterion says per compaction. Summary size is the summary's length in characters. Its baseline is the median of the shadow compactions in the trial, and until there are 3 of those, the 15,998-character median above.

The maintainer stops the trial, by setting `compaction` back to `shadow`, when any of these holds. `/decisions` shows each one as it is reached:

- a compaction fails, errors or is blocked with `on`, or the hook passed on instructions other than the person's text plus the list (recorded per compaction);
- after 5 `on` compactions, the summary holds under 50% of the listed names;
- one summary is more than twice the baseline, or the median `on` summary is more than 50% over it;
- the maintainer labels 2 `on` compactions `bad` with `/decisions bad compaction`.

The trial succeeds when, after at least 10 `on` compactions, all of these hold:

- the summary holds at least 70% of the listed names;
- a replay of the trial sessions finds the `on` summaries holding at least 38% of the names used afterwards, and at least 9 points more than the trial's shadow summaries;
- the median `on` summary is no more than 25% over the baseline;
- no stop criterion was met.

The trial fails when a stop criterion is met. It is inconclusive when 4 weeks pass with fewer than 10 `on` compactions, or when it ends with neither. A failed or inconclusive trial parks compaction, unless the maintainer extends the trial in a later record.

## Consequences

- SPEC-4 drops the model from "What is chosen" and changes "What leaves the machine" to nothing for a decision provider (TASK-26). Before `on` is built, SPEC-4 also gets its Modes, "What the harness is told" and ledger sections rewritten for this route (TASK-27).
- The ledger already records the mode and how many listed names the summary holds. It gains the summary's length, whether the person gave instructions, and whether they were passed through intact.
- `/decisions` gains a `bad compaction` label and shows the trial's counts and any stop criterion reached.
- Evidence from the trial keeps counts only; listed names stay in the local ledger (ADR-8).
- Known risk, measured only by the size criteria and the maintainer's labels: a list of up to 4,000 characters, most of it unused, may crowd decisions and open threads out of the summary, or dilute a person's own `/compact` focus.
- Making `on` the default, or extending it beyond the maintainer's sessions, needs a later record that cites the trial's results.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-29 | Initial record. | **structural** |
