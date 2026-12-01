---
"@moonshot-ai/agent-core-v2": minor
---

Extend `[secondary_model]` with `all_models`, `rule`, and per-model `{ description, effort }` entries. `all_models` widens the candidate set to every catalog model and keeps `[secondary_model.models]` entries as per-model hints and efforts; combining it with `default_effort` is a configuration error. `default_model` is optional with a models table (subagents then inherit the caller's model and thinking when the main agent picks none) and joins the candidates even when it is not a models key. Binding a pool model now rejects a configured effort it cannot honor, so a mid-session config change fails the spawn instead of passing the effort through. Section updates through `set` follow merge-patch rules: a `null` key, pool entry, or section deletes it. Subagent model reminders now include the selection rule and per-entry effort hints.
