---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Let a per-call LLM policy reject a completed response with a validation check (only recoveries may retry it, never backoff) and let a recovery ask for a cancellable delay before the next attempt. Compaction now runs its overflow shrinking and retry backoff inside one policy-driven request that keeps a shared attempt budget, instead of looping over separate requests.
