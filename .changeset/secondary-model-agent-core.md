---
"@moonshot-ai/agent-core-v2": minor
---

Extend `[secondary_model]` into a candidate pool with `follow_main`, whole-provider `providers`, a selection `rule`, and per-model `{ description, effort }` entries, requiring an explicit `model` for multiple candidates, supporting merge-patch `null` deletion, and removing `default_model`, `model`, and `default_effort` (ignored with a warning and dropped on save).
