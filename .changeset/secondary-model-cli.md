---
"@moonshot-ai/kimi-code": minor
---

Support multiple subagent model candidates in `[secondary_model]` (`follow_main`, `providers`, per-model `description` and `effort`, and `rule`) with `/secondary-model <alias>` to pin one or `/secondary-model follow` to reset, and remove `default_model`, `model`, and `default_effort` (ignored with a warning; list aliases under `[secondary_model.models]` instead).
