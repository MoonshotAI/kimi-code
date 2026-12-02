---
"@moonshot-ai/kimi-code": minor
---

Add `follow_main`, `providers` (all configured models of the listed providers, following catalog refreshes), selection rules, and per-model thinking effort to `[secondary_model]`. When multiple subagent models are configured, the agent must name one for every new subagent instead of falling back to `default_model`, while a single candidate binds automatically. `/secondary-model <alias>` now replaces `[secondary_model.models]` with that single model, `/secondary-model follow` resets subagents to follow the primary model, and `/provider` deletion, `/logout`, and `/provider refresh` prune removed providers and models from `[secondary_model]` (clearing the section when no candidates remain) instead of leaving stale entries in `config.toml`. Remove `[secondary_model] default_effort`, which is now ignored with a warning: set `effort` on each `[secondary_model.models]` entry instead, and entries without one use the model's own default effort.
