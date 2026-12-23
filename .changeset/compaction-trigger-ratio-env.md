---
"@moonshot-ai/kimi-code": patch
---

Add the `KIMI_LOOP_COMPACTION_TRIGGER_RATIO` environment variable to override the automatic compaction trigger ratio. Set it to a number from `0.5` to `0.99` to take precedence over `[loop_control] compaction_trigger_ratio`.
