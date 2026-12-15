---
"@moonshot-ai/agent-core-v2": patch
---

Preserve MCP tool annotations from `tools/list` on registered tools, and block Bash commands that are not statically read-only and MCP tools without `readOnlyHint: true` while Plan mode is active.
