---
"@moonshot-ai/agent-core-v2": patch
---

Scan literal Bash operands and redirection targets in the sensitive-file permission policy and request approval for sensitive paths in yolo mode; add `[permission] sensitiveFileGuard` (`sensitive_file_guard` / `KIMI_CODE_SENSITIVE_FILE_GUARD`, default `true`, gated by `dangerousCommandGuard`) to control the sensitive-file ask policy independently.
