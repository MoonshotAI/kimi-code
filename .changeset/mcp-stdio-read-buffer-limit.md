---
"@moonshot-ai/agent-core-v2": patch
---

Cap stdio MCP messages at 32 MiB by default, close transports that exceed the cap with a protocol error, and frame newline-delimited messages across chunks in linear time without retaining consumed source buffers. Servers that previously sent single frames larger than 32 MiB are now disconnected unless the limit is raised with `mcp.max_stdio_message_bytes` or `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES`.
