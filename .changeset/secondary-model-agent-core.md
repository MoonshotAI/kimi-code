---
"@moonshot-ai/agent-core-v2": minor
---

Pool-bound subagents now take thinking effort from `effort` on their `[secondary_model.models]` entry (accepted as a `{ description, effort }` inline table, falling back to the model's default effort, with `keep` and `KIMI_MODEL_THINKING_EFFORT` still applying) instead of `[thinking]`, while section-level `default_effort` is ignored with a warning and the session-scope pool validation service is removed.
