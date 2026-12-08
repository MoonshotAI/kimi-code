---
"@moonshot-ai/kimi-code-sdk": minor
---

Support `followMain`, `providers`, `rule`, and per-model `{ description, effort }` entries in the `[secondary_model]` configuration schema and serialization, replacing `defaultEffort`. `setConfig` merge-patches `secondaryModel` (`null` deletes keys, pool entries, or the section, and an empty `providers` array clears it) and accepts `null` for `defaultModel` and individual `models` entries to delete them. `writeConfigFile` adds table-valued `[secondary_model.models]` entries as per-entry sub-tables after the existing lines.
