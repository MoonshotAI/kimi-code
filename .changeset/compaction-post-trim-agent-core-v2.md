---
'@moonshot-ai/agent-core-v2': patch
---

Bound the post-compaction context to the model's compaction trigger threshold with a pluggable retention policy that pins the first user message, keeps tool exchanges whole, marks oversized pending input excerpts explicitly, and persists the retention budget and in-flight tail boundary so replay rebuilds the same history.
