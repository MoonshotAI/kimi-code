---
"kimi-code-app": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/app-core": patch
"@moonshot-ai/app-components": patch
---

Editing a provider keeps its key and model aliases, so the sessions that use its models keep working, and saving it no longer clears a model's protocol or output limit.
