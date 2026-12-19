---
"@moonshot-ai/kimi-code": patch
---

Add the `KIMI_CODE_TOOLS_DISABLED` environment variable to disable tools for every agent without editing `config.toml`. Set it to a comma-separated list of tool names or MCP globs such as `Agent,AgentSwarm,mcp__github__*` to override `[tools] disabled`.
