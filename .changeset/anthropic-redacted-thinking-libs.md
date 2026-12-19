---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Keep Anthropic `redacted_thinking` blocks marked as redacted on think parts and send them back as `redacted_thinking` with their original `data`, instead of as `thinking` blocks carrying the redacted data in `signature`. Parts saved before this fix have no marker and keep the old shape.
