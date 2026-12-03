---
"@moonshot-ai/agent-core-v2": patch
---

Tracked local processes that are still running when the host process exits are now force-killed by process group (a process tree kill on Windows), so a host that exits without disposing the engine no longer leaves them orphaned.
