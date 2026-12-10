---
'@moonshot-ai/agent-core-v2': minor
---

Add an App-scope MCP config editor for the global `mcp.json` and each trusted project's `.mcp.json` and `.kimi-code/mcp.json`: list entries per scope (global, project, plugin, managed) with a redacted summary and the effective enabled state, read one entry as written, parse pasted Claude Code-style JSON with per-server error codes, probe a draft entry with cancellation (`needs-auth` reported separately), save new or edited entries as written (batch creates are all-or-nothing and check every scope for name conflicts), and toggle `enabled` in the file that defines the server. Add `probeServer` to the MCP management service, new `mcp.server_conflict`, `mcp.server_read_only` and `mcp.project_untrusted` error codes, and edit `mcp.json` files in place so a write only touches the changed server entries, falling back to a full rewrite in the file's own indentation and line endings when the file has no `mcpServers` object.
