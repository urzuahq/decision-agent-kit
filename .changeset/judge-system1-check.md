---
'decision-agent-kit': minor
---

Add `cli/judge.ts`, a command that judges a git change (`node cli/judge.ts --base <rev> --head <rev>`) by asking SubQ Snap or Jev one question and printing a garita check report with a score, a threshold and a pin. `--replay <file.jsonl>` judges recorded changes and counts let-through and held at thresholds 0.3, 0.5 and 0.7. It has not been called live, and it blocks nothing.
