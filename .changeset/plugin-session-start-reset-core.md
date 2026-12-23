---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Suppress session-start refreshes for every plugin skill source change batch belonging to one plugin mutation, and only emit the no-active-session-starts reminder when the session previously rendered plugin session-start guidance.
