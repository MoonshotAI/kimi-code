---
"@moonshot-ai/agent-core-v2": patch
---

Plan config.toml writes from TOML AST ranges across quoted keys, dotted keys, dates, inline tables, and comments, and log a warning if full-file serialization is used.
