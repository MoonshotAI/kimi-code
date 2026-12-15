---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Recover from explicit HTTP 422 media download failures by retrying failed uploaded references first and otherwise omitting the rejected media in request-scoped recovery memory without rewriting session history.
