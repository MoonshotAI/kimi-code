---
"@moonshot-ai/kimi-code-account": patch
"@moonshot-ai/agent-core-v2": patch
---

Use a longer stale window for OAuth refresh file locks, recover cleanly when a lock is compromised instead of throwing uncaught or overwriting rotated tokens later, and share one token toolkit across marketplace requests so refreshes are coalesced.
