---
"@moonshot-ai/agent-core-v2": patch
---

Keep doubling the MCP reconnect delay until a connection stays up for 60 seconds instead of resetting it after every successful handshake, so a server that connects and then drops is no longer restarted every few seconds.
