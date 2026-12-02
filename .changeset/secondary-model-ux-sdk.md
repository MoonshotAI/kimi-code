---
"@moonshot-ai/kimi-code-sdk": minor
---

Add `followMain`, `providers`, `rule`, and per-model `{ description, effort }` entry support to the `[secondary_model]` configuration schema and serialization, and remove `defaultEffort` from it in favor of the per-entry `effort`. `setConfig` merges `secondaryModel` patches and deletes keys, pool entries, or the whole section passed as `null` (`providers` also clears on an empty array), and `removeProvider` prunes removed provider and model entries from `secondaryModel` (clearing the section when no candidates remain) instead of leaving stale references in `config.toml`.
