---
"@moonshot-ai/agent-core-v2": patch
---

Track the processes a `Bash` command leaves in its process group and end them when the session is closed, archived, or deleted, or when the host exits. Idle reclaim and `keep_alive_on_exit = true` keep them running.
