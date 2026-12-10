---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Disconnect stdio MCP servers that send a message or an unterminated stream larger than 32 MiB. Raise `[mcp] max_stdio_message_bytes` in `config.toml` or set `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` if a server needs larger messages.
