---
"@moonshot-ai/kap-server": patch
---

Accept an optional `session_id` on `POST /api/v1/plugins/{plugin_id}/mcp/{server_name}/tools/{tail}`, surface `expose_to_agent` and `module` on plugin MCP server descriptions, and route direct plugin MCP tool calls through the shared engine plugin MCP connection pool.
