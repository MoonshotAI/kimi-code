---
"@moonshot-ai/kimi-code": patch
---

Subagents bound through `[secondary_model]` now ignore the global `[thinking]` settings and use `default_effort` or the model's own default effort; set `default_effort = "off"` under `[secondary_model]` to keep their Thinking off.
