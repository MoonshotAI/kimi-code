---
"@moonshot-ai/agent-core-v2": patch
---

Bind `KIMI_LOOP_COMPACTION_TRIGGER_RATIO` to `loopControl.compactionTriggerRatio` with finite-number parsing over the `0.5`–`0.99` range, ignoring invalid values and keeping env-owned overrides out of config write-back.
