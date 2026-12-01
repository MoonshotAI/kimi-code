---
"@moonshot-ai/kimi-code": patch
---

Fix unhandled promise rejections that could terminate a session when a hook times out, a language server is torn down, or a tower inbox wake fails, and keep later tower wakes flowing after a wake fails.
