---
"@moonshot-ai/agent-core-v2": patch
---

Tracked local processes can now be force-killed synchronously with SIGKILL to their process groups (a process tree kill on Windows), so a host can still stop them while exiting or when a graceful shutdown stalls.
