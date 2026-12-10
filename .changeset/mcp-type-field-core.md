---
'@moonshot-ai/agent-core-v2': patch
---

Read the `type` field of MCP server entries when `transport` is absent: `sse` maps to the SSE transport, `http` and `streamable-http` to HTTP, and `stdio` to stdio. Unknown values, or a `type` whose required `url` or `command` is missing, still fall back to inferring the transport from `command` or `url`.
