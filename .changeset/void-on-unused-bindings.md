---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/minidb": patch
---

Stop using the `void` operator on values that are not calls: unused parameters and destructured values are named with a leading underscore instead. No behavior change.
