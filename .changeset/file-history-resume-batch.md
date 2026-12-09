---
'@moonshot-ai/agent-core-v2': patch
---

Keep one start checkpoint per turn when file history is replayed into a single batched draft on resume, so a turn that edited several files no longer reports all but the first as newly added after a restart.
