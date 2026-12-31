---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

A short network loss no longer ends the current task: the request is retried until the connection is back. When the connection stays away, the error says which host cannot be reached.
