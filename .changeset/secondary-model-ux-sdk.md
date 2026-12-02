---
"@moonshot-ai/kimi-code-sdk": minor
---

Add `followMain`, `providers`, `rule`, and per-model `{ description, effort }` entry support to the `[secondary_model]` configuration schema and serialization. `setConfig` merges `secondaryModel` patches and deletes keys, pool entries, or the whole section passed as `null` (`providers` also clears on an empty array).
