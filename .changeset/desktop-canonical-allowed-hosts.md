---
"kimi-code-app": patch
---

Match allowed hosts in `KIMI_CODE_ALLOWED_HOSTS` case-insensitively and ignore trailing dots, optional ports, and IPv6 brackets, and reject malformed entries at startup with a clear error.
