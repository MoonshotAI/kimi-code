---
"@moonshot-ai/agent-core-v2": patch
---

Support `exposeToAgent` and zero-dependency `module` entries under plugin `mcpServers` with `\n`-only UTF-8 NDJSON framing, share one pooled MCP connection per resolved plugin server configuration across sessions and direct plugin calls, and inject trusted `params._meta.kimi` caller and session metadata on plugin MCP `tools/call` requests.
