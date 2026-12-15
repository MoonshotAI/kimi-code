---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Add an opt-in sensitive-file confirmation guard (`[permission] sensitive_file_guard`, default `false`, also configurable via `KIMI_CODE_SENSITIVE_FILE_GUARD`) that, when enabled in Ask When Needed mode, asks before Bash commands that directly read or write sensitive files such as .env or SSH private keys via literal paths.
