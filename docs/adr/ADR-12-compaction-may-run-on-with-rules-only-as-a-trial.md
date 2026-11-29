---
Stable-Id: 01M8JHS5N4NM66QAZCGQ17GEJ0
Status: Proposed
Date: 2026-11-29
Author: beauwilliams
Deciders: beauwilliams
---
# 12 — Compaction may run on with rules only, as a trial

## Context

ADR-6 keeps compaction in shadow mode until a record cites replay evidence for changing it. SPEC-4 says what that replay must measure, and TASK-25 ran it over the maintainer's recorded sessions (`docs/evidence/TASK-25/compaction-replay-report.txt`).

At 9 real compactions, of the 722 names the agent used afterwards:

- the harness's own summary held 29%;
- the rules-only list held 23%, and the model's list 1%;
- the summary and the rules-only list together hold at most 42%, if the summarizer keeps every listed name.

The model said yes to almost no candidate, so it adds nothing over rules, and SPEC-4 already says `on` then uses rules only. Whether a summarizer told to keep the listed names actually keeps them, and what the longer instructions do to the summary, cannot be measured from recorded sessions. Only live compactions can show it.

Claude Code's plugin `session.compact` event lets a hook change the instructions the summarizer is given, on the way down, without changing which messages are summarized.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Stay in shadow | Nothing changes for anyone | The 42% upper bound is never tested |
| Rules-only `on` for everyone | Largest sample | Unmeasured effect on every user's summaries |
| Rules-only `on` as an opt-in trial in the maintainer's sessions | Tests the one variant with a gain, with nothing sent anywhere | Small sample, one person's work |
| Park compaction, as trimming was (MILE-7) | No further cost | Leaves the measured gap unaddressed |

## Decision

Compaction may run `on` with the rules-only list, as a trial:

- The model is dropped from compaction. The list comes from rules only, and compaction sends nothing to any provider in any mode.
- `on` is opt-in through the `compaction` setting. The default stays `shadow`.
- The trial runs in the maintainer's sessions only.
- In `on`, the hook appends the list to the summarizer's instructions, after any the person gave with `/compact`. It never replaces the person's instructions, never skips or blocks a compaction, and never changes which messages are summarized.

The trial stops at once on any compaction that fails, errors or is blocked with `on`, or any change to the person's instructions other than the append. It also stops when any of these holds:

- after 5 compactions, the summary holds under 50% of the listed names;
- the summary grows more than 50% over the shadow median;
- the maintainer marks 2 compactions `bad`.

It succeeds when, after 10 trial compactions or 2 weeks, whichever comes first, all of these hold:

- the summary holds at least 70% of the listed names;
- a replay of the trial sessions finds the summary holding at least 38% of the names used afterwards;
- the summary stays within 25% of its usual size;
- no stop criterion was met.

## Consequences

- SPEC-4 drops the model from "What is chosen" and changes "What leaves the machine" to nothing (TASK-26).
- `on` is built only after this record is Accepted (TASK-27), and the trial is measured by TASK-28.
- The ledger gains the fields the criteria need: mode, how many listed names the summary holds, the summary's length, and whether the person gave instructions.
- Making `on` the default, or extending it beyond the maintainer's sessions, needs a later record that cites the trial's results. If the trial fails, compaction is parked.
