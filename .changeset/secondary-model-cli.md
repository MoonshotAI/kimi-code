---
"@moonshot-ai/kimi-code": minor
---

Set a thinking effort per subagent model with `effort` on `[secondary_model.models]` entries, for example `"<alias>" = { effort = "high" }`. Pool subagents no longer follow `[thinking].enabled` or `[thinking].effort`, and `[secondary_model].default_effort` is now ignored with a warning; set `effort = "off"` on an entry to keep that model's Thinking off.
