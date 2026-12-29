---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Limit default text reads in `Read` to 2,000 lines and 50,000 characters; set `defaultMaxChars = 100000` under `[read]` in `config.toml` to restore the previous 100,000-character default.
