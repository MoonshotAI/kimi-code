---
"@moonshot-ai/kimi-code-account": patch
---

Take the cross-process lock on Windows too when refreshing, saving, or removing login credentials, and continue the refresh instead of throwing an uncaught error when that lock is lost.
