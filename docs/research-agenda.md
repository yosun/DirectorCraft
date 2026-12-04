# Research agenda

Status: proposed. None of these studies has been run. Nothing here is a result.

DirectorCraft claims that one control surface, with one command layer (dispatcher, journal, observation-derived state, undo), can supervise very different systems. Each domain suggests a different study. This file states the question, the comparison, the measures and the known limits of each.

## Principle: separate the command layer from the renderer

A win could come from the RTS look or from the command layer. Every study below should vary the two apart where it can:

- Same observations and commands, different renderer (map versus graph, or map versus list).
- Same renderer, with and without observation-derived state, change sets or undo.

Without this split, a result cannot be credited to the RTS metaphor.

## 1. CrewCraft: supervising several coding agents

Why it is the strongest first study: coding agents are asynchronous, run concurrently, vary in autonomy, fail in uncertain ways, and sometimes need a human to step in. These are the conditions that make supervisory control necessary.

**Question.** Does supervising several agents through DirectorCraft beat supervising them through chat sessions?

**Conditions (within subject, order counterbalanced).**
- A. The Kiro Crew dashboard with its session list (not bare chat, so the baseline is not a strawman).
- B. CrewCraft Live over the same agents.

**Tasks.** Several parallel coding tasks per participant, with faults injected at known times (a stalled agent, an edit to the wrong file, a failed test run). Seeding is what makes missed failures measurable.

**Measures.**

| Measure | Source |
| --- | --- |
| Task completion time | Journal: first command to last confirmed outcome |
| Intervention latency | Journal: failure observation (`observation.applied`, `at`) to the first operator command after it |
| Missed failures | Seeded faults with no operator command before the task ended |
| Context-switch cost | Selection and focus events. Selection is view state (INV-007) and is not journaled, so this needs separate instrumentation |
| Perceived workload | NASA-TLX after each condition |

**Known limits.**
- Needs real agents. The status line reads "Live Kiro: not verified" until the installed gateway returns an identifiable result with the app's intended credential. A pilot has to settle that first.
- Participants who know RTS games may do better in B. Record RTS experience and the Kiro Crew experience of each participant.
- The builders must not be the participants.

## 2. AWSCraft: spatial layout versus a dependency graph

Why it matters: cloud infrastructure has consequential and irreversible commands, permission boundaries, previews (change sets) and state that must come from observation. It tests those parts of the command layer well.

**Question.** Does spatial organization improve comprehension and decision-making without introducing false mental models?

**Conditions.**
- A. AWSCraft map.
- B. A dependency graph built from the same observations and entities. Not the AWS console, so only the renderer varies.

**Tasks.**
- Comprehension: "Is this bucket inside the VPC?", "Which instances sit behind this Auto Scaling group?", "What breaks if this is terminated?" Score correctness and confidence. A confident wrong answer is the false-mental-model signal.
- Decisions: change-set reviews that contain one planted bad operation. Count approvals of the bad one.

**Measures.** Answer accuracy, calibrated confidence, time to answer, bad-change approvals, undo and cancel use.

**Known limits.**
- Everything runs on the local simulator. No real AWS adapter has been exercised. Results apply to the interaction grammar, not to real infrastructure.
- The topology rules (no false containment of regional or global services; layout drag is not a configuration change) are part of what is tested. If the map does worse on the containment questions, those rules are not enough.

## 3. FilmCraft: command grammar for spatial work

Space is intrinsic to film (blocking, positions, timing, takes). So the question is not whether space helps. It is whether the shared grammar (select, group, command card, undo, timeline retime) helps compared with direct manipulation in existing tools.

**Question.** Does the DirectorCraft grammar reduce the effort of blocking a scene compared with a conventional 3D editor timeline?

**Measures.** Time to reach a target layout, number of corrections, replay fidelity (same journal gives the same shot), and errors that undo repaired.

**Known limits.** Performers are blocks. Results say nothing about animated character quality.

**Future link (not built).** APERTURE creates editable worlds. DirectorCraft could supply the interaction grammar for directing activity inside them. The integration is out of scope in `product.md` and must be described as future work.

## Order

1. CrewCraft pilot, because the journal already carries most of the metrics.
2. AWSCraft comprehension study, because the graph control is cheap to build over the same observations.
3. FilmCraft, last, because it needs a stronger baseline task.

## Instrumentation gaps

- Journal events carry `seq`, `at` and `cause`, which is enough for completion time, intervention latency and missed failures.
- Selection, focus and panel changes are view state and are not recorded. A study build needs a separate, opt-in event log for them.
- A graph renderer for the AWS control condition does not exist.
