---
"@moonshot-ai/kimi-code": patch
---

Load MCP server tools on demand by default and cap the wait for initial MCP discovery at 2 seconds, leaving servers that are still starting connected in the background. Set `deferred: false` or `[mcp] default_deferred = false` to restore top-level inline tools, adjust the wait with `[mcp] startup_wait_ms`, and reconnect stdio servers that fail their first startup from `/mcp` because they no longer retry automatically.
