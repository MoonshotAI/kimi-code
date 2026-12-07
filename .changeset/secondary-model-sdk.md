---
"@moonshot-ai/kimi-code-sdk": minor
---

`SecondaryModelConfig.models` entries accept `{ description?, effort? }` objects in addition to description strings, and `defaultEffort` is removed from the type; a `default_effort` still in `config.toml` is kept on disk but no longer parsed.
