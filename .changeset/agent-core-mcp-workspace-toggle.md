---
"@moonshot-ai/agent-core-v2": minor
---

Track the defining configuration layer for each MCP server and register the `mcp_management` experimental flag. Support adding workspace-scoped MCP servers and toggling any file-defined server on or off by writing `.kimi-code/mcp.json` overrides without modifying Git-shared `.mcp.json` files. Allow reading live workspace MCP connections without starting new server processes.
