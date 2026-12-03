---
"@moonshot-ai/agent-core-v2": patch
---

Cap stdio MCP messages at 32 MiB, close transports that exceed the cap with a protocol error, and frame newline-delimited messages across chunks in linear time without retaining consumed source buffers.
