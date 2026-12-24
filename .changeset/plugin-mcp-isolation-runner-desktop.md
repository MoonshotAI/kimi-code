---
"kimi-code-app": patch
---

Support `mcpServers.<name>.module` and `exposeToAgent: false` for local plugin backends, share a single MCP process between sessions and UI extensions, and pass active session context to plugin `ctx.mcp.callTool` calls (enable UI Extensions in Settings > Experimental > UI Extensions or set `ui_plugins = true` under `[experimental.desktop]` in `config.toml`).
