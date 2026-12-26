---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Tag user-cancelled MCP OAuth flows and missing OAuth client configuration with `details.reason` (`cancelled` or `config`) on `mcp.oauth_failed` errors, show a "Sign-in cancelled" page when the browser callback returns `access_denied`, and forward error `details` on the `40929` MCP OAuth error envelope.
