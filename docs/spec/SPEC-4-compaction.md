---
Stable-Id: 01M83AC3WDKXQWH9KS595EYQY5
Status: Draft
Date: 2026-11-23
Version: '0.5'
Author: beauwilliams
Subject: Compaction
---
# 4 — Compaction

## Purpose

When the harness compacts a long conversation, tell its summarizer which specific things later work will need, so they survive word for word: file paths, identifiers, commands, record ids, values. The harness still writes the summary; the kit only steers it.

Compaction defaults to shadow mode (ADR-3, ADR-6). ADR-12 allows `on`, with the rules-only list, as an opt-in trial in the maintainer's sessions; the route below is that trial's.

## What the sessions show

Recorded Claude Code sessions on the development machine hold 9 real compactions, 7 of them manual, each from about 200,000-410,000 tokens down to 10,000-21,000 (`node eval/compaction-losses.ts --exclude scratchpad`, `docs/evidence/TASK-8/native-compaction-losses.txt`). Counting names (paths, identifiers, hashes, flags) that existed before a compaction and that the agent used after it, each once, by what explains it at its first use:

| | Names | Share |
|---|---|---|
| Used after a compaction, and present before it | 743 | |
| In the harness's summary | 221 | 30% |
| In a message the harness kept word for word | 9 | 1% |
| Carried back by a later tool result or prompt first | 226 | 30% |
| None of these | 287 | 39% |

The summary is a narrative; it keeps few of the exact strings work continues with. Of the 513 names neither the summary nor a kept message held, 44% reach the agent again through later tool output and 56% are explained by nothing the count sees, which includes names the agent rebuilt or had from elsewhere. Some of those calls would have happened anyway, so this bounds the waste rather than measuring it. That gap is what this feature targets. Unlike trimming, it does not have to guess at arrival what will matter: at compaction, the whole conversation so far is known.

## Harness support

Documented behaviour, from the Claude Code hooks reference and the Codex hooks and configuration reference, not yet checked in a live session (the development machine has moved to Claude Code 2.1.329):

| Harness | Before compaction | After compaction | Compaction |
|---|---|---|---|
| Claude Code 2.1.323 (documented) | `PreCompact` hook gets `trigger` and `transcript_path`; its standard output, up to 10,000 characters, becomes instructions for the summary. It can also block compaction. | `PostCompact` gets the summary text, read-only. A `SessionStart` hook with source `compact` adds its output to the compacted context. | `shadow` and `on` |
| Codex 0.167.2 (documented) | `PreCompact` hook gets `trigger` only; no transcript content and no way to add instructions. `compact_prompt` in the configuration sets the summary prompt for every compaction. | `PostCompact`, no summary text. | `shadow` from the kit's own turn files only |

The kit's Claude Code plugin does not use `PreCompact`. It handles the plugin `session.compact` event (`hooks/register.ts`), which carries the trigger, the messages and the summarizer's `instructions`, lets the handler pass on a changed copy with `next({ ...e, instructions })`, and returns the summary messages. The repository's stand-in types (`types/claude-code/index.d.ts`) give this shape; Claude Code does not document how it treats changed `instructions`.

Neither harness documents a way for a plugin to write the summary itself or keep chosen messages verbatim. Steering through the summary's instructions, or adding a short list back after it, are the only supported routes. Both need checking in a live session: the documentation does not say whether added instructions extend or replace a person's `/compact` text. TASK-27's live check covers this for `session.compact`.

## What is chosen

1. **Candidates, by rule.** From the conversation since the previous compaction, every name as defined above that appears in a tool call's input or result, or in the person's messages. Each candidate carries where it was last seen and how often.
2. **Protected.** Names in the person's messages in the current task, and file paths the agent edited. They go on the list first, and the budget cut never removes them; if they alone exceed the budget, the most recently seen are kept.
3. **Rest, by rule.** The other candidates follow, most recently seen first, ties by most often seen.
4. **Budget.** The list, one name per line, fits in 2,000 characters in every mode (ADR-12), so `on` and shadow entries in the trial compare the same lists. The replay results below used 4,000.

## What the harness is told

In an `on` compaction, Claude Code only, the `session.compact` handler passes on the instructions as the person's own `/compact` text, if any, then a blank line, then:

```
Keep each of these strings exactly as written somewhere in the summary:
<one name per line>
```

No line of description is asked for per name. The messages and the trigger are passed on unchanged, and the handler never skips or blocks a compaction or changes which messages are summarized.

The list is built before the compaction, on the machine. If building it throws, or takes longer than 1 second, the instructions are passed on unchanged and the entry records why. The list is built synchronously, so a slow build still delays that compaction by its own length; the budget and the candidate scan bound it.

Nothing is added for `precompute` compactions, compactions that carry an `agentId` (a subagent's or a fork's own), or a session under one of `disabledPaths`.

## Modes

- `off`: does nothing and sends nothing.
- `shadow` (default, ADR-3, ADR-6): at each compaction, records the list it would have given; the harness compacts as usual. No provider key is needed and nothing is sent. The summary is compared with the list afterwards, in the ledger, without its text. Only Claude Code is handled; the Codex command hook records nothing for compaction.
- `on`: Claude Code only, opt-in, as ADR-12's trial. Compactions alternate, counted per machine across sessions: the first is `on`, the next shadow, and so on. A compaction that adds nothing (above) does not advance the count.

## What leaves the machine

Nothing goes to a decision provider, in any mode. The list is chosen on the machine by rule.

## What the ledger records

Per compaction: the trigger, token counts before and after, the number of candidates, the names listed, how many of them the summary contains, the summary's length in characters, and the time taken. Names are recorded; no surrounding text.

With `compaction: on`, each entry also records:

- `applied`: `on` when the list was added to the instructions, `shadow` when it was not;
- `instructionsGiven`: whether the person gave `/compact` text;
- `instructionsIntact`: for an `on` compaction, whether the instructions passed on were exactly the person's text followed by the list;
- `fallback`, when the list was not added: `slow` or `error`;
- the list's length in characters.

The person's text itself is never recorded.

## The trial in `/decisions`

With `compaction: on`, `/decisions` shows the trial's counts from the ledger: `on` and shadow compactions so far, the share of listed names `on` summaries held, the median summary length for each against the baseline, labels, and any ADR-12 stop criterion reached. `/decisions bad compaction` labels the most recent `on` compaction in the session as bad, which ADR-12 counts as a stop when 2 are labelled. The stop and success criteria are ADR-12's; this spec does not restate them.

## What must be measured before `on`

Replay over recorded sessions, for each real compaction and for simulated ones at earlier turns:

- **Kept and used:** of the names used after the compaction, how many the list would have kept, against a rules-only list: the protected names, then the remaining candidates by most recently seen, ties by most often seen, at the same 4,000-character budget. TASK-25 measured a model's list against it; the model did not beat it and was dropped (ADR-12). On real compactions, also against the harness's summary alone; simulated compactions have no summary to compare with.
- **Noise:** listed names never used afterwards, as a share of the list.
- **Refetches avoided:** names the agent fetched again after a real compaction that the list held.
- **Effect on the summary:** in a live session, whether the listed names appear in the summary and the summary stays within its usual size.

### Replay results

`node eval/compaction-replay.ts --exclude scratchpad --ask`, then `--rescore` for the lines on top of the summary, over the maintainer's recorded sessions from all projects, with SubQ snap, one request per point (`docs/evidence/TASK-25/compaction-replay-report.txt`, TASK-25). `--ask` was removed with the model in TASK-26. Of the names the agent used after each point:

| | Real compactions (9) | Simulated points (41) |
|---|---|---|
| Names used after, present before | 722 | 2,015 |
| Rules-only list keeps | 23% (85% of the list unused) | 43% (83% unused) |
| Model list (0.5) keeps | 1% (90% unused) | 2% (86% unused) |
| Harness summary keeps | 29% | — |
| Summary plus the rules-only list, if the summary kept every listed name | 42%; the names the summary lacked take about 3,500 characters, of a list that fills the 4,000-character budget | — |
| Summary plus the model list, likewise | 30% | — |

- The model said yes to almost no candidate: about 8 names per real compaction and 6 per simulated point at 0.5, nearly the same lists at 0.3 and 0.7. It does not beat the rules-only list, so the model was dropped (ADR-12).
- The rules-only list on its own keeps less than the summary, but holds 92 used names the summary lacked. If the summarizer kept every listed name, the share would rise from 29% to at most 42%. The instructions would be the full list, up to the 4,000-character budget, and 85% of the listed names go unused.
- Refetches avoided by the rules-only list: 30 of 217 at real compactions; the model list avoided none.
- The summary's 29% here and 30% in the losses table above are different counts: the replay leaves the previous summary's names out of what existed before a point, as the live list does.
- Not yet measured: whether the summarizer actually keeps listed names when told to, and what the longer instructions do to the summary. That needs live `on` runs.

## Open questions

- Whether a short list added back after compaction (`SessionStart`, source `compact`) is more reliable than instructions to the summarizer.
- Whether Codex is worth supporting through `compact_prompt`, which cannot change per compaction.

## Known gaps

- Names are a proxy for what work needs. Decisions, reasons and open threads are left to the harness's summary.
- The evidence cannot tell a refetch the summary caused from one that would have happened anyway, nor a name the agent rebuilt from one it lost.
- What the agent used after a real compaction was shaped by the summary it got, which favours the summary in the comparison.
- Nine compactions, seven manual, from one person's sessions.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-11-23 | Initial record. | **structural** |
> | 2026-11-28 | Session counts regenerated: a trailing `.` or `:` is no longer part of a name, and a ninth compaction was recorded. | **substantive** |
> | 2026-11-29 | Replay results added (TASK-25). Session counts regenerated without the harness's re-sent request rows, which had been read as conversation. | **substantive** |
> | 2026-11-29 | Model dropped from compaction (ADR-12, TASK-26). | **substantive** |
> | 2026-11-29 | The `on` route for ADR-12's trial: what the summarizer is told, alternation, fallback, ledger fields and the trial in `/decisions`; the list budget is 2,000 characters (TASK-27). | **substantive** |
