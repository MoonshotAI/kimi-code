---
"@moonshot-ai/agent-core-v2": patch
---

Put a subagent scope that is restored on demand for a client back into the scope cache's eviction queue, so it no longer stays in memory for the rest of the session. Log each scope eviction and any cache left over capacity at info level, warn once when a finished subagent's eviction has been deferred for 30 minutes, and bound the wire flush awaited before an eviction by `KIMI_CODE_SUBAGENT_SCOPE_EVICT_TIMEOUT_MS`.
