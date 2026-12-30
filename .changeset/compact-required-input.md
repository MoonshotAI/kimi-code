---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Keep unanswered input intact during normal compaction and avoid rejecting a completed summary solely because the local size estimate exceeds the context window.
