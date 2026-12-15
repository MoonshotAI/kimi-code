---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Ask before Bash commands that directly read or write sensitive files such as .env or SSH private keys in Ask When Needed mode, configurable via `[permission] sensitive_file_guard` or `KIMI_CODE_SENSITIVE_FILE_GUARD`.
