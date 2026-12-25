---
'decision-agent-kit': patch
---

Text is scrubbed of credentials before it is cut to length, so a key lying across a cut is no longer sent in part. The scrubber also catches named values in JSON, on a command line and holding quotes or spaces, service tokens, passwords in URLs, and long random strings with no name beside them. Commit ids, UUIDs and ULIDs are kept. Every pattern now stays fast on long text.
