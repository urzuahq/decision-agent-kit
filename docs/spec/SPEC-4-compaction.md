---
Stable-Id: 01M83AC3WDKXQWH9KS595EYQY5
Status: Draft
Date: 2026-11-23
Version: '0.7'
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
| Codex 0.167.2 (documented) | `PreCompact` hook gets `trigger` only; no transcript content and no way to add instructions. `compact_prompt` in the configuration sets the summary prompt for every compaction. | `PostCompact`, no summary text. | Not handled by the kit |

The kit's Claude Code plugin does not use `PreCompact`. It handles the plugin `session.compact` event (`hooks/register.ts`), which carries the trigger, the messages and the summarizer's `instructions`, lets the handler pass on a changed copy with `next({ ...e, instructions })`, and returns the summary messages. The repository's stand-in types (`types/claude-code/index.d.ts`) give this shape; Claude Code does not document how it treats changed `instructions`.

Neither harness documents a way for a plugin to write the summary itself or keep chosen messages verbatim. Steering through the summary's instructions, or adding a short list back after it, are the only supported routes. Both need checking in a live session: the documentation does not say whether added instructions extend or replace a person's `/compact` text. The live check for `session.compact` is recorded in `docs/evidence/TASK-27/live-on-compactions.txt`.

## What is chosen

1. **Candidates, by rule.** From the conversation since the previous compaction, every name as defined above that appears in a tool call's input or result, or in the person's messages. Each candidate carries where it was last seen and how often.
2. **Protected.** Names in the person's messages in the current task, and file paths the agent edited. They go on the list first, and the budget cut never removes them; if they alone exceed the budget, the most recently seen are kept.
3. **Rest, by rule.** The other candidates follow, most recently seen first, ties by most often seen.
4. **Budget.** The names joined by newlines, the newline between two names counted and the line before them not, fit in 2,000 characters in every mode; the list stops at the first name that would not fit. ADR-12 sets 2,000 for `on`; shadow uses the same budget, which changes its list from the 4,000 characters it used before TASK-27, so that `on` and shadow entries in the trial compare the same lists. The replay results below used 4,000; `docs/evidence/ADR-12/list-budget-replay.txt` gives the bound at 2,000.
5. **Known keys.** Names containing a provider key the kit knows, or part of one, are left out (TASK-26, TASK-29), so a key is not put into the summarizer's instructions.

## What the harness is told

In an `on` compaction, Claude Code only, the `session.compact` handler passes on these instructions:

- with no `/compact` text, or only whitespace: the block below;
- otherwise: the person's text unchanged, a blank line (`\n\n`), then the block.

```
Keep each of these strings exactly as written somewhere in the summary:
<one name per line>
```

No line of description is asked for per name. The messages and the trigger are passed on unchanged, and the handler never skips or blocks a compaction or changes which messages are summarized.

Unlike shadow, which records after the compaction, an `on` compaction builds the list before calling `next`. The `disabledPaths` check runs first, then the slot is read and taken, both untimed; the slot decides whether there is a list to build at all. The 1-second limit runs from when the slot has been taken until the block is ready, and covers reading the previous summary's fingerprints from the ledger and building the list, together. In an `on` slot the key lookup below is awaited inside the same limit, before the list is built, so the list is scrubbed before it reaches the instructions; a lookup that has not finished in time, such as a slow `apiKeyCommand`, gives `fallback: slow`, and the lookup carries on in the background for later compactions; a lookup that fails gives the list scrubbed of the keys known so far, as in shadow. The asynchronous reads are raced against it. The candidate scan is synchronous and cannot be interrupted, so its time is measured when it finishes. ADR-12 asks for the instructions unchanged when the list is "not ready within 1 second"; because of the synchronous scan, a slow build is discarded after it finishes, and it still delays that compaction by its own length. The budget and the candidate scan bound it.

The instructions are passed on unchanged when the build throws (`fallback: error`), passes 1 second (`slow`), or yields no names (`empty`, which ADR-12 does not name). In every mode, a failure is logged by its category only, never by an error's text; this changes the shadow path, which logged the error's message before TASK-27.

Nothing is added, no slot is taken and no entry is recorded for `precompute` compactions, compactions that carry an `agentId` (a subagent's or a fork's own), or a session under one of `disabledPaths`.

## Modes

- `off`: does nothing and sends nothing.
- `shadow` (default, ADR-3, ADR-6): at each compaction, records the list it would have given; the harness compacts as usual. No provider key is needed and nothing is sent; see below for how the chosen provider's key is kept out of the list. The summary is compared with the list afterwards, in the ledger, without its text. Only Claude Code is handled; the Codex command hook records nothing for compaction.
- `on`: Claude Code only, opt-in through the `compaction` setting, documented as ADR-12's trial; the setting accepts `off`, `shadow` and `on`. TASK-27 builds this route; until it lands the setting accepts `off` and `shadow` only.

### Alternation

With `compaction: on`, compactions alternate between an `on` slot and a shadow slot. The slot is kept per machine in `~/.claude/decision-agent-kit/compaction-trial.json`, as `{"next":"on"}` or `{"next":"shadow"}`, which only the plugin reads or writes, and only with `compaction: on`. A missing, unreadable or malformed file reads as `on`; if it cannot be written, that compaction runs as `on`, whatever the file said, the failure is logged as `slot`, and every compaction runs as `on` until it can be written; `/decisions` shows the `on` and shadow counts, so the imbalance is visible. A compaction takes the slot when it starts, after the skips above, and writes the other slot back at once. A compaction whose `next` throws, returns `skip` or returns no summary messages has used its slot and records no ledger entry; in an `on` slot whose `next` throws or returns `skip`, a `failed` line is written to the trial file (below), so a blocked compaction reaches ADR-12's first stop. One with no summary messages writes nothing. A fallback uses up an `on` slot. Switching `compaction` to `shadow` or `off` and back leaves the file as it was.

Neither file is locked across processes, and the plugin's file interface has no append, so each write reads the file and writes it back whole. Two sessions compacting at the same moment can take the same slot, which only makes the alternation drift, and can lose one of two trial-file lines written at once. The trial runs in one person's sessions, where that is rare, and the loss is accepted rather than locked against. The trial file grows by one short line per compaction, a few hundred over the trial's 6 weeks.

## What leaves the machine

Nothing goes to a decision provider, in any mode. The list is chosen on the machine by rule.

Compaction resolves the chosen provider's key only to remove it from the list and the ledger; it never sends the key or hands it to anything. The key comes from `apiKey`, then the chosen provider's variable, then `apiKeyCommand`, in the stop check's order, and the lookup is shared with the stop check. With the stop check `shadow` or `on`, compaction may run `apiKeyCommand`, once per process by compaction: in a shadow compaction in the background after the compaction's result is returned, and in an `on` slot before it, within the 1-second limit above; compaction does not retry a failed or timed-out command (the stop check still does, on its next turn), and its output and errors are not logged or recorded. With the stop check `off`, compaction does not run the command, so a key that comes only from `apiKeyCommand` is covered by the generic redactor alone. A key under 8 characters is not removed.

## What the ledger records

Per compaction: the trigger, token counts before and after, the number of candidates, the names listed, how many of them the summary contains, the summary's length in characters, and the time taken. Names are recorded; no surrounding text.

With `compaction: on`, every entry, in either slot, also records:

- `slot`: `on` or `shadow`;
- `applied`: `on` when the list was added to the instructions, otherwise `shadow`;
- `instructionsGiven`: whether the person gave `/compact` text other than whitespace;
- `instructionsIntact`, when `applied` is `on`: whether the string passed to `next` equals the person's text joined with the block as above. It shows what the hook sent, not what the summarizer received, so it is true by construction unless the hook is wrong; whether the person's text survives in Claude Code is shown only by the live check;
- `fallback`, when an `on` slot did not apply the list: `slow`, `error` or `empty`;
- `listChars`: the block's length in characters.

The person's text is never recorded, and the handler copies `instructions` into no logged value.

`~/.claude/decision-agent-kit/compaction-trial.jsonl` holds three kinds of line, and nothing else:

- `{"kind":"entry", ...}` for each ledger entry, with only `at`, `session`, `trigger`, `slot`, `applied`, `fallback`, `instructionsGiven`, `instructionsIntact`, `listedCount`, `inSummary`, `summaryChars` and `listChars`;
- `{"kind":"failed","at","session","trigger","slot":"on","reason"}` for an `on` slot whose `next` threw (`reason: threw`) or returned `skip` (`reason: skipped`);
- `{"kind":"label","label":"bad","session","at"}`, where `at` is the labelled entry's.

No line holds names, text or fingerprints. The plugin's file interface reads and writes known paths but cannot list a directory, so the trial is counted from this file rather than from every session's ledger.

## The trial in `/decisions`

With `compaction: on`, `/decisions` reads `compaction-trial.jsonl` and shows:

- `on` compactions (`applied: on`), shadow compactions (`slot: shadow`) and fallbacks, and the date of the first `on`;
- the share of listed names that `on` summaries held, pooled: names held over names listed, across `applied: on` entries; once there are 5 or more, it is checked at each compaction against ADR-12's 50% stop;
- the median summary length of `on` compactions and of shadow compactions, against the baseline: the median of `slot: shadow` entries once there are 3, until then 15,998 characters (ADR-12);
- compactions labelled bad;
- each ADR-12 stop criterion reached. ADR-12's first stop is reached by a `failed` line, an `on` slot with `fallback: error`, or an entry with `instructionsIntact: false`; `slow` and `empty` fallbacks do not reach it;
- at the 10th `on` compaction, the criteria the hook can compute (held share, median size, no stop), with the replay criterion shown as pending until `eval/compaction-replay.ts` is run over the trial sessions (TASK-28);
- "inconclusive" when 6 weeks pass from the first `on` with fewer than 10.

Fallbacks count in neither the held share nor the baseline. `failed` lines count only toward ADR-12's first stop, not as `on` compactions or toward the 10th. `/decisions` only reports: the maintainer ends the trial by setting `compaction` back to `shadow`.

`/decisions bad compaction` adds a `label` line to `compaction-trial.jsonl` for the most recent `applied: on` entry in the current session, and says which; with none, or with `compaction` not `on`, it says there is nothing to label and writes nothing. Labels count across sessions for ADR-12's stop at 2, each `(session, at)` once. There is no `good compaction` label. `/decisions good` and `/decisions bad`, the stop-check labels in the session ledger, are unchanged and never count compaction labels.

The stop and success criteria are ADR-12's; this spec does not restate them.

## What was measured before `on`

Replay over recorded sessions, for each real compaction and for simulated ones at earlier turns:

- **Kept and used:** of the names used after the compaction, how many the list would have kept, against a rules-only list: the protected names, then the remaining candidates by most recently seen, ties by most often seen, at the same 4,000-character budget (the replay's). TASK-25 measured a model's list against it; the model did not beat it and was dropped (ADR-12). On real compactions, also against the harness's summary alone; simulated compactions have no summary to compare with.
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
- The rules-only list on its own keeps less than the summary, but holds 92 used names the summary lacked. If the summarizer kept every listed name, the share would rise from 29% to at most 42%. At that budget the instructions would be the full 4,000-character list, and 85% of the listed names go unused; the trial uses 2,000 (ADR-12).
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
> | 2026-11-29 | Compaction resolves the provider key only to remove it from the list (TASK-29). | **substantive** |
> | 2026-11-29 | The `on` route for ADR-12's trial: what the summarizer is told, alternation, fallback, ledger fields and the trial in `/decisions`; the list budget is 2,000 characters (TASK-27). | **substantive** |
| 2026-11-29 | A `skip` in an `on` slot writes a `failed` line with `reason`; an unwritable slot file runs the compaction as `on`; the 1-second limit starts once the slot is taken (TASK-27). | **substantive** |
