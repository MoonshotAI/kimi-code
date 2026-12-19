---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Preserve Anthropic `redacted_thinking` blocks with a `redacted: true` marker on thinking parts so they stay separate from signed thinking blocks during accumulation and message conversion, and are lowered back as `{ type: "redacted_thinking", data }` instead of a `thinking` block with the redacted data as its signature.
