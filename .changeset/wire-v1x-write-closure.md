---
"@moonshot-ai/agent-core-v2": patch
---

Persist loop journal records directly through the 1.x wire boundary while keeping context message, clear, and compaction records as durable domain fold tokens; remove retired 1.x loop event classes and replay builders, and enforce the pure-leaf 1.x wire boundary in lint checks.
