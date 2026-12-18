---
"@moonshot-ai/kimi-code": patch
---

Background Bash tasks no longer have a 10-minute default timeout, including commands promoted to background after a foreground timeout; they run without a timeout unless a `timeout` (or `bash_task_timeout_s` config) is explicitly set. Small task outputs (up to 2 KiB) are included inline in completion notifications, and after context compaction a reminder lists still-running background tasks so they are not lost from context.
