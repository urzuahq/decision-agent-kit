---
'decision-agent-kit': patch
---

The judge and the Codex stop check now run on Node 24.0 and 24.1. There they printed nothing and exited 0, so the judge looked like a pass and the stop check never ran.
