---
"@moonshot-ai/kimi-code-sdk": minor
---

Support `followMain`, `providers`, `rule`, and per-model `{ description, effort }` entries in the `[secondary_model]` configuration schema and serialization. `SecondaryModelConfig` no longer has `defaultModel`, `model`, or `defaultEffort`: those keys still in `config.toml` are ignored until `[secondary_model]` is saved (which removes them), and `setConfig` drops them from a patch instead of writing them. `setConfig` merge-patches `secondaryModel` (`null` deletes keys, pool entries, or the section, and an empty `providers` array clears it). `writeConfigFile` adds table-valued `[secondary_model.models]` entries as per-entry sub-tables after the existing lines.
