---
"@moonshot-ai/kimi-code-sdk": patch
---

Stop a subagent's own background tasks when `TaskStop` stops the subagent so it cannot self-wake as an orphan.
