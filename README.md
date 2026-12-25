# decision-agent-kit

Tooling that lets a coding agent's harness ask a decision model about the session and act on the
answer. A decision model returns a yes/no probability, a choice or a score, and no generated text,
so a check costs about a second and a fraction of a cent.

The kit is built to work across harnesses and across decision models. One core holds the checks;
each harness gets a thin adapter, and each model is a base address, a model name and a key.

| Harness     | Status                                                                         |
| ----------- | ------------------------------------------------------------------------------ |
| Claude Code | Works, as a plugin (function hooks, early access)                              |
| Codex       | Works, as a plugin (command hooks); run live in shadow only, with `codex exec` |
| Others      | Any harness that can run a command when a turn ends                            |

| Decision model | Status                                            |
| -------------- | ------------------------------------------------- |
| SubQ Snap      | Works; the default                                |
| TypeSafe Jev   | Configured from its documentation, not yet called |
| Levanto Sage   | Configured from its documentation, not yet called |

| Check                                | Status                                                           |
| ------------------------------------ | ---------------------------------------------------------------- |
| Stop check: is the turn really done? | Works, in shadow mode by default                                 |
| Trimming tool output as it arrives   | Measured and parked (SPEC-2)                                     |
| Compaction that keeps items verbatim | Shadow by default, `on` as an opt-in trial, Claude Code (SPEC-4) |
| Risk gate on shell commands          | Measured and parked (SPEC-3)                                     |

The plan is in [`docs/epic/`](docs/epic/), and what each check has been measured to do is in its
spec.

Trimming and the risk gate were built as far as a decision function and replayed over recorded
sessions. Neither earned a place: trimming cut no better than keeping the first and last lines, and
the sessions held almost nothing for the risk gate to catch. Both are switched off and not wired
into any harness.

## Quick start

Paste this into your coding agent (Claude Code or Codex):

```text
Set up decision-agent-kit for the harness you are running in. Read
https://raw.githubusercontent.com/urzuahq/decision-agent-kit/main/skills/setup-decision-agent-kit/SKILL.md
and follow it. Ask me before you touch an API key.
```

The agent installs the plugin, asks where your key lives, and shows you how to confirm a check was
recorded. The same steps, by hand, are below. Once installed, the plugin carries that skill, so
"set up decision-agent-kit" also works later.

## The stop check

At the end of each turn the kit reads what the turn did, without a model:

- which files were edited,
- which test, build or lint commands ran, whether each passed, and whether it ran after the last
  edit.

Rules settle what those facts prove. A check that failed after the last edit is flagged with no
model call. A check that passed after the last edit counts as verified.

The model is asked only how the final message reads, and only for a turn that did real work:

| Question                                                                  | Flagged when                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Does the reply claim the change works?                                    | Files were edited and nothing was run afterwards                              |
| Does the reply leave requested work undone, with nothing needed from you? | The reply offers the rest as a next step, or stops to ask whether to continue |

A flagged turn gets a note under the reply. The note never re-prompts the agent and never blocks
anything.

How often it was wrong on replayed sessions:

| Finding                                     | Flagged when it shouldn't be | Real cases missed |
| ------------------------------------------- | ---------------------------- | ----------------- |
| Claims a change works, nothing was run      | 0 of 4                       | 0 of 8            |
| Leaves work undone, nothing needed from you | 23 of 176 (13%)              | 11 of 26 (42%)    |

The first row is only 12 turns, too few to call it reliable. Models labelled these turns, and no
person has checked the labels yet. Many of the turns in the second row were picked because they were
likely to hold undone work, so expect a different rate in everyday use. These rates are why the
default is shadow mode.

## Modes

Every check has a mode, set in the plugin's options:

| Mode     | Behaviour                                                    |
| -------- | ------------------------------------------------------------ |
| `off`    | Does not run                                                 |
| `shadow` | Decides and records the decision; shows nothing. The default |
| `on`     | Shows a note under a reply it flags                          |

Decisions are appended to `~/.claude/decision-agent-kit/ledger/<session id>.jsonl`. The ledger holds
verdicts, probabilities and counts, not session text.

`/decisions` shows what was decided this session. `/decisions good` and `/decisions bad` label the last decision,
which is the data thresholds are tuned from.

## Setup: Claude Code

In Claude Code, add this repository as a marketplace and install the plugin:

```text
/plugin marketplace add urzuahq/decision-agent-kit
/plugin install decision-agent-kit@decision-agent-kit
```

From a shell, the same two steps are `claude plugin marketplace add urzuahq/decision-agent-kit` and
`claude plugin install decision-agent-kit@decision-agent-kit`.

To pin a release, add the marketplace at its tag: `claude plugin marketplace add urzuahq/decision-agent-kit#vX.Y.Z`.
An unpinned install follows the head of `main`, which may be ahead of the last release. The latest
release is `v0.3.0`; [`CHANGELOG.md`](CHANGELOG.md) says what each release holds.

Function hooks are early access in Claude Code, so they load only with a variable set:

```sh
export CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1
```

The marketplace install has been run on a clean profile with Claude Code 2.1.329, from GitHub and
from a local path (`docs/evidence/TASK-12/install.txt`). The checks themselves have been run from a
checkout (`claude --plugin-dir /path/to/decision-agent-kit`), not yet from a marketplace install.

The `provider` option picks the decision model: `subq` (the default), `jev` or `sage`. Each
provider is a URL, a pinned model and a key variable. The `model` option overrides the pinned model.

| Provider | Name         | Key variable      | Status                                 |
| -------- | ------------ | ----------------- | -------------------------------------- |
| `subq`   | SubQ Snap    | `SUBQ_API_KEY`    | Called from this repository            |
| `jev`    | TypeSafe Jev | `JEV_API_KEY`     | From its documentation, not yet called |
| `sage`   | Levanto Sage | `LEVANTO_API_KEY` | From its documentation, not yet called |

The key is read from the plugin's `apiKey` option, then the chosen provider's variable, then the
command in `apiKeyCommand`. Only the chosen provider's variable is read.

## Setup: Codex

The kit installs as a Codex plugin (verified against Codex 0.167.2). It needs Node 24 on the path;
there is no build step.

```sh
codex plugin marketplace add urzuahq/decision-agent-kit
codex plugin add decision-agent-kit@decision-agent-kit
```

Then export the chosen provider's key variable (`SUBQ_API_KEY` by default), or set
`DECISION_AGENT_KIT_KEY_COMMAND` to a command that prints the key. Codex asks you to review a
plugin's hooks before it runs them.

The plugin registers one command, `cli/hook.ts`, on three hook events. To register it by hand
instead, copy [`examples/codex-hooks.json`](examples/codex-hooks.json) into Codex's `hooks.json`.

Settings are environment variables: `DECISION_AGENT_KIT_STOP_CHECK` (`off`, `shadow` or `on`;
shadow is the default), `DECISION_AGENT_KIT_PROVIDER` (`subq`, `jev` or `sage`) and
`DECISION_AGENT_KIT_KEY_COMMAND`.

Decisions are appended to `ledger/<session id>.jsonl` in the state directory: the plugin's data
folder under `~/.codex/plugins/data/`, or `$DECISION_AGENT_KIT_HOME` when that is set. Registered by
hand, it is `~/.local/state/decision-agent-kit`. Entries carry `"harness": "codex"`.
A check that could not run (no key, timeout, an error from the provider) is recorded as an entry
with a `skipped` reason, and the reason is printed on standard error.

Codex reports a shell command's output with no exit code, so a test or build run after the last edit
has no outcome the kit can read. The decision model is asked whether the check's output shows a
failure, and the verdict becomes `failing_check`, `verified`, or stays `unknown` when the answer is
in between. The plugin has been installed from GitHub, and run in shadow with `codex exec`
from a local install; an interactive session is untested. With `on`, findings are printed as a
`systemMessage`; that is covered by tests (`tests/cli-hook.test.ts`) and has not been run live.

Between events the turn's prompt and command output are kept in
`<state directory>/turns/<session id>.jsonl`, readable by the owner only, and removed when the turn
ends.

## What leaves the machine

The stop check sends the chosen provider the final message of the turn, the request that started it, and the
check commands that ran. When the only changes in a turn came from shell commands, it also sends up
to 8 of those commands, to ask whether they changed project files. Where it cannot tell whether the last check passed, it also sends an excerpt of that check's
output, up to 4,000 characters. That is every check in Codex, which reports no exit status, and in
Claude Code any check run behind a pipe, `;`, `||` or a new line, where the exit status may not be
the check's. Credential-shaped text is replaced before anything is cut to length and
sent: known key formats, a value of 8 characters or more beside a name such as `token` or `api_key` (in
JSON and on a command line too), a password in a URL, and random-looking runs of 32 or more letters and
digits. This lowers exposure and does not remove it. With no such name beside it, a password, a
mnemonic, a UUID, a short hex key or a base64 key broken up by `+` or `/` is not caught, and nor are a
few in a hundred of the shortest random strings. Counts and version
numbers beside a name such as `tokens` are kept. Some spellings of a named value are missed too, such as
a typed declaration (`KEY: string = '…'`) or a triple-quoted
string, or a URL password holding a `:` or `/`. List a directory in `disabledPaths` and sessions started under it
send nothing. The ledger records which provider and model each decision used.

The judge (`cli/judge.ts`) runs only when someone or a CI job calls it. It sends the change's paths,
line counts and diff, and the risk class when one is given. Paths and diff are redacted in the same
way, and the diff is capped. `disabledPaths` does not apply to it.

Compaction sends nothing to any provider. At each compaction in Claude Code, the list of names to
keep is chosen on the machine by rule; the compaction itself is unchanged, and the ledger records
the names and the summary's length, never the text around them. Compaction resolves the chosen
provider's key only to remove it from the list, and never sends it or hands it to anything. With the
stop check `shadow` or `on`, it may run `apiKeyCommand` in the background, once per process by
compaction. With the stop check `off`, a key that comes only from `apiKeyCommand` is covered by the
generic redactor alone.

`compaction: on` is an opt-in trial (ADR-12); the default stays `shadow`. Compactions then
alternate: one adds the list, names only and at most 2,000 characters, to the summary's
instructions after any `/compact` text the person gave, and the next runs in shadow. If the list is
not ready within 1 second, fails or is empty, the instructions go through unchanged. Each
compaction that returns a summary adds a line of counts, never names or text, to
`~/.claude/decision-agent-kit/compaction-trial.jsonl`; one in an `on` slot that throws or is
skipped adds a `failed` line instead, and one with no summary messages writes nothing; `/decisions` shows the trial's state and
`/decisions bad compaction` labels the session's last compaction that added the list.

## Judging an edit to a protected path

`node cli/judge.ts edit` is the judge urzua's harness calls before an agent edits a protected path
(urzua's `harness.guardrails.protected-paths.judge`).

Callers run the installed, pinned entry point rather than a path into a checkout:

```sh
scripts/install-dak.sh 0.3.0 <commit of v0.3.0>
```

```yaml
harness:
  guardrails:
    protected-paths:
      judge: { command: [dak, judge, edit], timeout_s: 10, on_error: escalate }
```

`install-dak.sh <version> <commit>` needs Node 24 or later and git. Every run clones the tag afresh
without the user's git config or `GIT_*` variables, refuses it unless it is that commit and holds that
version, replaces `~/.local/share/decision-agent-kit/v<version>-<commit>` (or the same under
`DAK_PREFIX`) with it, and points `~/.local/bin/dak` there. The judge is only as trustworthy as that
directory: an agent that can write to it can change the verdict.
`dak judge <args>` runs `cli/judge.ts <args>` and adds nothing to standard output. It reads one JSON object in the
`urzua.judge/1` schema on standard input: `schema`, `path`, `tool`, `actor`, `repo`, `gate`,
`before`, `after`, `diff`, `urzua_version`, `released_versions` and `harness_update`. It prints
`{"verdict": ..., "reason": ...}` and a newline on standard output and exits 0 for every verdict;
the reason starts with the rule that decided. Standard error carries one JSON line with the rule,
the source (`rule`, `model` or `error`) and any model advice. Exit 2 is only for a usage error on
the command line. The verdict is `allow` or `escalate`; `refuse` is reserved and not produced yet.

The rules, in order; the first that matches decides:

1. Input that cannot be judged (not JSON, another schema, a missing, absolute or `..` path,
   ill-typed fields, over 8 MB) and any error escalate.
2. `config`: any edit to a `.urzua/config` file or to anything under `.garita/` escalates, and the
   reason names `acceptance`, `authority`, `protected-paths`, `guardrails`, `risk` or `checks` when the
   edit touches them.
3. `released-output`: allowed when `harness_update` says a released version not older than the
   installed urzua writes this path, and `after` is exactly that text. A deletion never matches.
4. `ci-pin`: allowed when a workflow under `.github/workflows/` changes only its `urzuahq/urzua` or `urzuahq/urzua-action` pin,
   with its `# vX.Y.Z` comment and any `URZUA_VERSION` and `URZUA_SHA256` values, to one released version no older than before. A ref or comment must read exactly `v<version>`. A pinned commit
   must be that release's tag commit, checked with `git ls-remote` against the repository the pin names, run outside the repo with no
   inherited git config and sending only the tag name; a failed lookup escalates.
5. `harness-file`: other edits to `.urzua/cache/`, `.urzua/harness.lock`, an override log under
   `.urzua/` or `.git/` escalate.
6. `needs-person`: everything else escalates.

The model never allows an edit (ADR-4). For an edit that reaches rule 6, and only when a key is set,
the judge also asks the chosen provider whether the edit is only a version update and records the
answer on standard error; the verdict stays `escalate`. That request sends the path and its diff,
redacted and capped as the change judge's are. It gets at most 6 of urzua's 10 seconds and is skipped
when under 7 remain; a failure or timeout is recorded as `model_error`.

## Development

```sh
make install
make hooks-install  # wire the git hooks that run the decision-record check
make ci             # format, lint, type-check, tests, decision records
make replay         # replay recorded sessions through the stop check; ARGS=--ask sends them to the provider; add --provider jev or sage
```

Decisions are recorded in [`docs/adr/`](docs/adr/) and specifications in [`docs/spec/`](docs/spec/),
managed with [urzua](https://github.com/urzuahq/urzua).

## License

MIT
