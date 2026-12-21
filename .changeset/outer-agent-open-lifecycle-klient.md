---
"@moonshot-ai/klient": patch
---

Resolve write calls (including shell and contributed command execution) through the outer agent opening boundary in the memory transport while keeping read and event-stream calls unblocked during startup, and start session MCP with a bounded wait when listing session MCP servers without opening the agent loop.
