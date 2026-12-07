---
"kimi-code-app": minor
---

Replace the single subagent model dropdown in Settings with an Available models multi-select (including Follow current session and per-provider All models), per-model descriptions and thinking effort, and a Model selection rule card. When multiple models are selected, the agent must choose one explicitly for each new subagent. Removing one model of an All models provider keeps the provider's other models as individual picks, and removing models no longer asks for confirmation. Thinking effort set in the old dropdown is now ignored with a warning — set it on each model's row instead — and deleting, renaming, refreshing, or logging out a provider cleans up its subagent model entries. Providers with no models stay visible in the picker so a selected empty provider can be unchecked, and an empty selection without Follow current session reports a configuration error instead of silently using the main model.
