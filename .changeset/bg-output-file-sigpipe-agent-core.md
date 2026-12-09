---
"@moonshot-ai/agent-core-v2": patch
---

Spawn local background shell commands with stdout and stderr attached directly to the task output log file, and keep open foreground output streams draining in an unreferenced state after the drain grace period expires so surviving backgrounded grandchildren do not hit SIGPIPE.
