---
"@moonshot-ai/kimi-code-sdk": patch
---

Throw `KimiError` with its error code when a request that changes the goal, model, mode, or context of a session is refused, instead of the internal error type.
