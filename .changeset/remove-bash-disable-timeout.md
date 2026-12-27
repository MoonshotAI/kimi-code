---
"@moonshot-ai/kimi-code": patch
---

Remove the `disable_timeout` parameter from the `Bash` tool. Background commands already run without a timeout by default; pass `timeout` (up to 24 hours) to set an explicit limit, or configure `bash_task_timeout_s` for a default background timeout.
