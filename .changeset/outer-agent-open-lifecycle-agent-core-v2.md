---
"@moonshot-ai/agent-core-v2": patch
---

Split agent creation from opening: write entry points and cron fire delivery share a single outer opening phase (bounded MCP startup wait, tool restoration, and one-shot loop construction) while read entry points see restored bindings immediately, and unopened loops reject submissions instead of queuing them.
