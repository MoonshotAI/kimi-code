---
"kimi-code-app": minor
---

Replace the single subagent model dropdown in settings with an Available models multi-select (including Follow main model and a per-provider All models option that locks the group and follows provider refreshes), per-model descriptions and thinking effort, and a Model selection rule card. When multiple subagent models are selected, the agent must name one for every new subagent instead of falling back to a default, and deleting, editing, renaming, refreshing, or logging out a provider now prunes or migrates `[secondary_model]` entries (clearing the section when no candidates remain) instead of leaving stale entries in `config.toml`. A thinking effort picked in the old subagent model dropdown is now ignored with a warning; pick it again on that model's row.
