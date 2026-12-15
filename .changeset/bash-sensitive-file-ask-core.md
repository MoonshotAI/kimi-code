---
"@moonshot-ai/agent-core-v2": patch
---

Add `[permission] sensitiveFileGuard` (`sensitive_file_guard` / `KIMI_CODE_SENSITIVE_FILE_GUARD`, default `false`, gated by `dangerousCommandGuard`) to control the sensitive-file ask policy independently; when enabled, scan literal Bash operands and redirection targets in yolo mode and request approval for sensitive paths.
