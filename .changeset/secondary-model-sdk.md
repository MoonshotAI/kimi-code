---
"@moonshot-ai/kimi-code-sdk": minor
---

Support `followMain`, `providers`, `rule`, and per-model `{ description, effort }` entries in the `[secondary_model]` configuration schema and serialization, replacing `defaultEffort`. `setConfig` merge-patches `secondaryModel` (`null` deletes keys, pool entries, or the section, and an empty `providers` array clears it), accepts `null` for `defaultModel` and individual `models` entries to delete them, and `removeProvider` prunes removed provider and model entries from `secondaryModel`. `writeConfigFile` writes `[secondary_model.models]` entries as inline tables in candidate order.
