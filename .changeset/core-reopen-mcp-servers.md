---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/acp-server": patch
---

Replace the caller-provided MCP servers of an open session when it is resumed with `mcpServers`, instead of ignoring them.
