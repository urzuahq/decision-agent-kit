---
'decision-agent-kit': minor
---

`node cli/judge.ts describe` prints the judge's description as one JSON object (contract version, tool name and version, `system: 1`, arguments, environment variables and exit codes) without a key, a repository or the network. `--replay` with a file that holds no line now exits 2 instead of 0.
