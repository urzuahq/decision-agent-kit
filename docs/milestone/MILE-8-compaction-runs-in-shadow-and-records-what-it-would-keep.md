---
Stable-Id: 01M7KN10QT1FYVT25WCHDPBSQR
Status: Done
Date: 2026-11-17
Author: beauwilliams
Epic: EPIC-3
---
# 8 — Compaction runs in shadow and records what it would keep

## Outcome

When the harness compacts, the ledger records which items the kit would have kept word for word and which it would have dropped. The harness does its usual compaction.

## Done means

- A spec defines the items, the questions asked about them and the guards — evidence: spec:docs/spec/SPEC-4-compaction.md
- A live compaction writes a keep-and-drop record — evidence: code:docs/evidence/TASK-9/live-compactions.jsonl
- The request stays within the size ADR-6 sets — evidence: code:docs/evidence/TASK-9/live-compactions.jsonl

## Evidence

Set to Done by the maintainer's page decision #193 (2026-11-29). SPEC-4 defines the items, the question and the guards (TASK-8). The live entries in `docs/evidence/TASK-9/live-compactions.jsonl` (TASK-9) are the keep-and-drop records, and record each request's size: 494 and 1,707 characters of state, 269 and 1,130 input tokens, against SPEC-4's bound of about 16,000 characters and 4,000 tokens.
