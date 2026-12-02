---
"@moonshot-ai/kimi-code": minor
---

Add `follow_main`, `providers` (all configured models of the listed providers, following catalog refreshes), selection rules, and per-model thinking effort to `[secondary_model]`. With a subagent model pool configured, the agent must now name a model for every new subagent instead of falling back to `default_model`, and pool models ignore the global `[thinking].effort`. `/secondary-model <alias>` now replaces the pool with that single model.
