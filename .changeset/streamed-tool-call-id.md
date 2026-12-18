---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/acp-server": patch
---

Attach the normalized tool call id to streamed tool call argument chunks during per-attempt LLM stream normalization, so each attempt naturally resets its stream index bindings on retry and consumers read the tool call id from each chunk instead of maintaining their own stream index maps.
