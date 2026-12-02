---
"@moonshot-ai/kimi-code": patch
---

Subagents bound through `[secondary_model]` now ignore the global `[thinking]` settings and use the effort set on their `[secondary_model.models]` entry or the model's own default effort; set `effort = "off"` on an entry to keep its Thinking off.
