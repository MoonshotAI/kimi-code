---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Carry the provider's error message, code, and status into the failure of a subagent whose model request is rejected or runs out of retries, so tool results, background task notifications, and `subagent.failed` events no longer contain `[object Object]`. Such foreground subagents now report `stop_reason: provider_error`, and a status-less stream error whose message describes a rate limit requeues its swarm member.
