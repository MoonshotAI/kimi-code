---
"@moonshot-ai/agent-core-v2": patch
---

Keep a tool call that is still waiting on a streamable HTTP MCP server when its connection is replaced: the old connection takes no new requests and closes once the running calls settle, or after five seconds. Log the error types and codes behind an MCP call that ends without a result, with a separate type for calls cut at that limit.
