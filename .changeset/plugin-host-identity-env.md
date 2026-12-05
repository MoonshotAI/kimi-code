---
"@moonshot-ai/agent-core-v2": patch
---

Pass the host identity headers (`X-Msh-Platform`, `X-Msh-Version`, `X-Msh-Device-Name`, `X-Msh-Device-Model`, `X-Msh-Os-Version`, `X-Msh-Device-Id`) to stdio plugin MCP servers as the matching `KIMI_MSH_*` environment variables; `KIMI_MSH_*` values already set in the host environment take precedence.
