---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Fix sessions getting stuck retrying empty or thinking-only responses near the model context limit instead of compacting the conversation and continuing.
