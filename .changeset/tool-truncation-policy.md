---
'@moonshot-ai/agent-core-v2': patch
---

Replace the agent-scoped tool result truncation service with core result limiters applied during result settlement, preserve oversized output in the task output store, let paginated file reads opt out through their static limiter, and remove the per-call spill exemption result field.
