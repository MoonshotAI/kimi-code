---
"@moonshot-ai/agent-core-v2": patch
---

Disable proactive auto-compaction with a warning after two completed auto-compactions fail to bring the post-compaction request size (excluding messages added after compaction) below the trigger threshold or shrink it by at least 20%, ignoring cancelled or failed compactions and resetting the circuit breaker when the model, compaction threshold configuration, active tool policy, or baseline request overhead changes, or after a measured sub-threshold request.
