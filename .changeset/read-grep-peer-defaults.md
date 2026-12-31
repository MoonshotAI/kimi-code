---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Limit default text reads in `Read` to 2,000 lines and 50,000 characters. Set `default_max_chars = 100000` under `[read]` in `config.toml` to restore the previous 100,000-character default.

Keep image and video support in `Read` when you resume a session after an update changes the tool's parameter descriptions.
