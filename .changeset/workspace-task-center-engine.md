---
"@moonshot-ai/agent-core-v2": minor
---

Add durable Cron execution history by default, serialized handoff in the original session, recovery, extra manual runs, and cancellation of future scheduled work. The former task-center config and environment overrides no longer disable execution tracking; cron.disabled still disables scheduling. Older records can have incomplete history. Remove the claim that users cannot manage Cron tasks while retaining task ID and change or cancellation guidance.
