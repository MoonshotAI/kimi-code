---
"@moonshot-ai/agent-core-v2": patch
---

Take a cross-process lock while refreshing, saving or clearing an MCP OAuth grant, so processes that share a grant spend a rotating refresh token only once.
