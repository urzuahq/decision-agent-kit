---
'decision-agent-kit': minor
---

`node cli/judge.ts edit` judges an agent's edit to a protected path for urzua's harness: it allows only urzua's own released output and a CI pin moved to a released urzua version, and escalates everything else, including every edit to the gate config. A model may add advice to an escalation and never allows. `scripts/install-dak.sh` installs a pinned release and links `dak` onto PATH, so callers run `dak judge edit`.
