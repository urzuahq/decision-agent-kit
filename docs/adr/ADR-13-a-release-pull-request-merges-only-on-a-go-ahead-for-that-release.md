---
Stable-Id: 01M8RC7BZZYF0A6WVVVBNB2VFV
Status: Proposed
Date: 2026-12-01
Author: beauwilliams
Deciders: beauwilliams
---
# 13 — A release pull request merges only on a go-ahead for that release

## Context

Agents open pull requests in this repository as the maintainer and merge routine ones themselves after an independent review (TASK-30). A release pull request publishes a version people install, which an agent should not do on its own judgement. The maintainer set the release policy for this repository on 2026-11-28 (decision 179).

## Options considered

| Option | Pros | Cons |
|---|---|---|
| Agents merge release pull requests like any routine change | Fastest | A version ships without the maintainer choosing to ship it |
| A release pull request merges only on a relayed go-ahead for that release | The maintainer chooses each release; everything else keeps moving | A release waits for the maintainer |

## Decision

A release pull request merges only when the maintainer's go-ahead for that exact release has been relayed. A go-ahead for one release does not carry to the next.

## Consequences

- Releases wait on the maintainer; other routine work does not.
- The go-ahead is recorded as the relayed decision, since agents open pull requests as the maintainer and GitHub approvals cannot show it.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-01 | Initial record. | **structural** |
