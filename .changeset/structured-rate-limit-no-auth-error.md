---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Retry rate-limit responses automatically when they arrive with HTTP 401 or 403 and an explicit rate-limit error code, instead of reporting them as sign-in failures.
