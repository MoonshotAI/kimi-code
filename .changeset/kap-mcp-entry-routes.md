---
'@moonshot-ai/kap-server': minor
---

Add MCP config entry routes for managing servers file by file: `GET /api/v1/mcp/entries` lists entries with their `source` (custom, plugin, managed) and `scope` (global, project) without merging scopes, filterable by repeatable `source` and `scope` and by `project_id`, and `POST /api/v1/mcp/entries:read`, `:parse`, `:test`, `:save` and `:set-enabled` read one entry as written, validate pasted JSON with per-server error codes (`"type": "sse"` is reported as `unsupported-type`), probe a draft entry (cancelled when the request closes), create or update entries as written, and toggle `enabled` in the defining file. New error codes: `40944` name conflict (with the conflicting entries in `details`), `40945` read-only plugin or managed server, `40946` untrusted project.
