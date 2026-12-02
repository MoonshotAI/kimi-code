---
"@moonshot-ai/agent-core-v2": patch
---

Terminate a stdio MCP server's whole process group when its stdout closes or it exits on its own, after giving it one second to exit by itself, and escalate to SIGKILL while any process of the group is still alive, instead of only destroying its pipes. Closing the client now waits for that termination, so a reconnect starts the replacement only after the old group is gone. Previously each automatic reconnect left the old server and its descendants running. Local host processes now report whether their process group is still alive and no longer run `taskkill` for a process that has already exited on Windows.
