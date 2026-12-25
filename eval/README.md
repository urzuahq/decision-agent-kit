# Evals over recorded sessions

Most of these scripts replay recorded agent sessions through a feature. Some send text from those sessions to the decision model's provider: `replay.ts`, `risk-gate.ts`, `trim.ts` and `check-outcome.ts` with `--ask`, and `unfinished-variants.ts` always. The others send nothing.

Before a run that sends:

- **Ask the maintainer first when the set holds another project's sessions.** Name the projects and the number of sessions in the question. A project listed in `disabledPaths` stays out: these scripts do not read that setting.
- **Limit the run to the projects agreed.** The default folder is `~/.claude/projects`, which is every project, and the scripts that send have no option to pick one; an unknown option is ignored. Copy the agreed project folders, as real folders and not links, into a new folder and pass it as `--sessions <folder>`, two separate arguments: any other form falls back to every project. Whichever script will send, run `replay.ts` on that folder without `--ask` first and check the `project` values in `eval/out/replay.jsonl`: the other scripts that send do not record a project. `unfinished-variants.ts` sends only the turns in its `--keys` file.
- **Scrub, then cut.** The features redact the whole text before cutting it to length. Keep that order in anything a script adds: a cut made first can leave part of a key that no longer has its shape.
- **Send no raw command output.** Output is where keys and private data are printed most, and a reply that quotes it still gets through.
  - `check-outcome.ts` and `trim.ts` exist to send output, so with `--ask` they run only on sessions made for the test.
  - The stop check sends a check's output when it cannot tell whether the check passed. Run `replay.ts` without `--ask` on the copied folder first, and take the sessions with a row whose `verdict` is `unknown` out of the copied folder, or those turns out of the `--keys` file.
  - A command the person ran with `!` is recorded as their own text, output included. Take sessions that contain `<bash-stdout>` or `<bash-stderr>` out of the copied folder.
- **Write down what was sent:** the date, the provider, the model, and the number of items sent (turns, commands or outputs) per project. Project names stay in `eval/out/`, which is not committed (ADR-8).

Scrubbing lowers exposure and does not remove it (see "What leaves the machine" in the main README).
