---
"@moonshot-ai/klient": patch
---

Wait for the agent loop to finish starting up before checking whether it is busy in the in-memory transport, so a prompt sent while MCP servers are still connecting is admitted after startup instead of being rejected as busy.
