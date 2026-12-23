---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Treat MCP response validation errors as protocol failures and stop retrying tool calls that returned malformed results.
