---
"@moonshot-ai/agent-core-v2": patch
---

Cascade `TaskStop` and timeout stops on a subagent task to stop the subagent's own active background tasks so a killed subagent cannot self-wake from a later child task notification.
