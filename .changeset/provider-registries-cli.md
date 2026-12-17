---
"@moonshot-ai/kimi-code": patch
---

Share the key of a custom registry imported with `kimi provider add` across all of its providers, so re-importing with a new `--api-key` rotates it everywhere and refreshes no longer revert it; existing imports are migrated automatically.
