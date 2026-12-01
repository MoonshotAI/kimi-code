---
"@moonshot-ai/kimi-code": patch
---

Fix the update prompts hanging forever when the terminal or pipe closes before an answer, report a failing `kimi import-sessions` run instead of crashing, and reject `--port`, `--limit` and `--lines` values that are not plain integers instead of silently using the leading digits.
