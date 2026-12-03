---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/minidb": patch
---

Stop using the `void` operator on values that are not calls: unused bindings take a leading underscore, and reads kept for their effect are assigned to an unused local. No behavior change.
