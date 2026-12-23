---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Keep `Agent` and `AgentSwarm` subagents within the active agent profile's `tools` and `disallowedTools` restrictions instead of restoring disabled tools such as `Write`, `Edit`, and `Bash`.
