---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Pass custom validation messages to zod through the `error` option instead of the deprecated `message` option. The reported messages are unchanged.
