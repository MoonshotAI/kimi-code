---
"@moonshot-ai/kimi-code": patch
---

Write Bash command output directly to the task log file so detached processes no longer crash with broken-pipe errors when the CLI exits, and stop terminating background tasks after 16 MiB of output.
