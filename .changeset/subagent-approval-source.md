---
"@moonshot-ai/acp-server": patch
---

Add a `sub agent · <description>` text entry to the `toolCall.content` of `session/request_permission` when a sub agent asks, falling back to the agent ID when no running task describes it.
