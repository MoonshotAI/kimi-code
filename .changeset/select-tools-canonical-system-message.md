---
'@moonshot-ai/agent-core-v2': patch
---

Store dynamic tool schema origin metadata in system message attributes when loading deferred tools so compaction accounting and reset deduplication recognize injected schemas consistently.
