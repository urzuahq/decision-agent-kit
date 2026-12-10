---
'decision-agent-kit': minor
---

`node cli/judge.ts describe` prints the judge's description as one JSON object (contract version, tool name and version, `system: 1`, arguments, environment variables and exit codes) without a key, a repository or the network. `judge check --base <rev>` is the form garita calls: `--head` now defaults to `HEAD`, and the file is executable. `--replay` with a file that holds no line now exits 2 instead of 0. `judge score --base <rev>` prints the score object garita reads from a System 1 check and exits 0 whatever the score, 2 when it cannot score.
