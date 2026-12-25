# Evals over recorded sessions

These scripts replay recorded agent sessions through a feature. Some send text from those sessions to the decision model's provider: `replay.ts`, `risk-gate.ts`, `trim.ts` and `check-outcome.ts` with `--ask`, and `unfinished-variants.ts` always. The others send nothing.

Before a run that sends:

- **Ask the maintainer first when the set holds another project's sessions.** By default a script reads every project under `~/.claude/projects`. Name the projects and the number of turns in the question, and limit the run to the ones agreed.
- **Scrub, then cut.** Run the redactor on the whole text before cutting it to length. A cut made first can leave part of a key that no longer has its shape.
- **Send no command output.** Output is where keys and private data are printed most. `check-outcome.ts` and `trim.ts` exist to send output, so with `--ask` they run only on sessions made for the test. The stop check, which `replay.ts` and `unfinished-variants.ts` run, sends a check's output when it cannot tell whether the check passed: leave those turns out.
- **Write down what was sent:** the date, the provider, the model, and the number of turns per project. Result files stay in `eval/out/`, which is not committed.

Scrubbing lowers exposure and does not remove it (see "What leaves the machine" in the main README).
