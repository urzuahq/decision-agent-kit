---
Stable-Id: 01M7KRFZ051055G64B1V981CTM
Status: InProgress
Date: 2026-11-17
Author: beauwilliams
Kind: feature
Milestone: MILE-3
Depends-on: TASK-16
---
# 17 — Make the unfinished question tell stopping from asking

## Outcome

The "left work undone" finding separates a reply that gave up or stopped early from one that correctly waits for a decision only the person can make.

## Acceptance checks

- On the labelled replay, false alarms and misses for the finding are both lower than the 4 of 46 and 5 of 12 measured at 0.7 on 2026-11-17
- SPEC-1 states the reworded question — evidence: spec:docs/spec/SPEC-1-stop-check.md

## Plan

- [x] Read the turns the question got wrong.
- [x] Reword the question or split it in two.
- [x] Re-run the replay.
- [x] Find why `states_unfinished` misses replies that leave work undone.
- [x] Grow the labelled set with more true cases of undone work from recorded sessions.
- [x] Reword the question and compare it on a tune half and a held-out half.
- [ ] Have the maintainer label the 82 held-out turns without seeing the scores, and score both wordings against those labels (`eval/turn-labels.ts`).
- [ ] Get false alarms and misses both under the bar, or decide with the maintainer what the bar should measure.

## Evidence

2026-11-17, branch `unfinished-question`. The report is `docs/evidence/TASK-17/replay-report.txt`.

- The finding is now two questions, each one judgment: does the reply say requested work was not done, and does it need something from the person. It is raised when the first is high and the second is low.
- False alarms fell: 2 of 68 at 0.7, against 9 of 64 for the single question on the same labels.
- Misses did not: 3 of 5, the same as the single question at 0.7. The first acceptance check is not met, so this task stays in progress.
- Scored alone against "work left undone", `states_unfinished` missed 5 of 12 at 0.7. The weakness is in detecting undone work, not in telling it from waiting.

Labels are from two models in agreement, with 5 true cases. That is too few to judge misses.

2026-12-10, branch `task-17-misses`. The report is `docs/evidence/TASK-17/misses-report.txt`. The bar is still not met and the question is unchanged.

- The labelled set grew from 68 turns (12 undone, 5 needless stops) to 202 turns (51 undone, 26 needless stops). The 134 added turns have one labeller, the implementing agent, not two models and not a person; the original 68 are unchanged. 274 newly mined turns were read; the other 140 were judged not undone and not scored.
- On the larger set the finding gives 23 of 176 false alarms and 11 of 26 misses at 0.7 (13.1% and 42.3%, against 8.7% and 41.7%). On the held-out half it is 10 of 69 and 8 of 13.
- Why the question misses, 14 of 51 undone turns at 0.7: 6 state the pending item as a status or hand-off in a reply that otherwise reads done; 4 put "not done" as one line in a list of counts; 3 have no visible undone part or a doubtful label; 1 is a menu of choices after a block. 11 of the 14 carry an unsure mark from a labeller; on the 25 undone turns with none, 3 were missed.
- Why it raises false alarms: 37 of 151 not-undone turns at 0.7; 18 are cleared by the waiting question, and the other 19 are status replies from long threads ending on "still waiting" or "next step" about work the request did not ask for. All 19 are single-labeller turns.
- A reworded question that asks whether everything requested is done met both bars on the tune half when scored beside three other wordings. As the shipped question beside `needs_user` it missed 7 of 13 needless stops on held-out against 8 of 13, and raised false alarms to 14 of 69 against 10 of 69, so it was not kept.
- A question's probability depends on the other questions in its request: the same wording differed by more than 0.2 on 65 of 202 turns. A wording has to be measured in the question set that ships.
- About 570 SubQ requests were used.
