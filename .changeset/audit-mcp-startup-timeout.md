---
"@moonshot-ai/kimi-code": patch
---

Load MCP server tools on demand by default and cap the wait for initial MCP discovery at 2 seconds, leaving servers that are still starting connected in the background. Set `deferred: false` or `[mcp] default_deferred = false` to restore top-level inline tools, adjust the wait with `[mcp] startup_wait_ms`, and reconnect stdio servers that fail their first startup from `/mcp` because they no longer retry automatically. On models without dynamic tool loading, MCP tools from servers that finish connecting after the wait are only announced, not added to the tool list; increase `[mcp] startup_wait_ms` or start a new session to call them.
