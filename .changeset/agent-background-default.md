---
"@moonshot-ai/agent-core-v2": patch
---

Default `Agent` tool calls to background execution (`run_in_background` omitted now behaves as `true`); pass `run_in_background=false` to run a subagent synchronously in the foreground.
