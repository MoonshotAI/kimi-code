---
'@moonshot-ai/agent-core-v2': patch
---

Mark the compaction task active before announcing compaction start so session activity reports a running compaction as busy and idle session reclaim does not unload a session mid-compaction.
