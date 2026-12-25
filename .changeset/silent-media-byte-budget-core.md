---
'@moonshot-ai/agent-core-v2': patch
---

Omit older inline media silently when a request exceeds the 20 MB byte budget instead of emitting a warning event, and suppress video duration budget warnings on compaction requests without consuming future turn warnings.
