---
"@moonshot-ai/kimi-code": patch
---

`kimi -p --output-format stream-json` no longer records the same tool call twice, writes incomplete call arguments, or splits a reply in two when a background command ends.
