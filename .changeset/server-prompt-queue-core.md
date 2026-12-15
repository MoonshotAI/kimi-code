---
'@moonshot-ai/core': minor
---

Add atomic prompt reordering and queue-change notifications to the agent loop's prompt inbox, keep queued user prompts scheduled after an earlier user prompt is blocked at turn start, and keep blocked background-notification turns held so restored notifications do not retry in a loop.
