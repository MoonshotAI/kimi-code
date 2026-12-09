---
"@moonshot-ai/agent-core-v2": patch
---

When a Bash command exits while processes in its group are still running, the tool now hands that process group to the environment registry as a session-retaining resource: its output pipes keep draining so the processes are not killed by SIGPIPE, idle reclaim skips the session while the group lives, and the group is stopped (SIGTERM, then SIGKILL after the kill grace period) when the session is drained, the environment is disposed, or the host process exits.
