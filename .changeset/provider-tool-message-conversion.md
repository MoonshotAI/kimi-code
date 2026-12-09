---
"@moonshot-ai/kimi-code": patch
---

Add a `tool_message_conversion` provider option to pick the wire format of tool results. Set `extract_text` or `keep_parts` under `[providers.<name>]` when the upstream only accepts one of the two.
