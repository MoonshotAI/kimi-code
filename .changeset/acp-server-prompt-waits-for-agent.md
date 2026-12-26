---
"@moonshot-ai/acp-server": patch
---

Queue a `session/prompt` behind a turn the agent started on its own instead of answering `turn.agent_busy`, and stop both on `session/cancel`.
