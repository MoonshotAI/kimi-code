---
"@moonshot-ai/agent-core-v2": minor
---

Pool-bound subagents resolve their thinking effort from the `effort` on their `[secondary_model.models]` entry, falling back to the bound model's own default effort, so the global `[thinking]` section (`enabled` and `effort`) no longer applies to pool models and a blank `effort` counts as unset. Pool entries accept a `{ description, effort }` inline table alongside the plain description string; entry efforts are validated at session creation and again when a spawn binds a pool model, the available-models reminder marks them as `[effort: ...]`, and entries without an effort are written back as plain strings. The section-level `default_effort` key is removed: a value still in `config.toml` loads with a warning, is ignored, and stays on disk. Replacing a scalar TOML value with an inline table now edits it in place, keeping sibling order and line comments.
