---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Preserve unknown OpenAI Chat Completions extension fields on assistant messages, content parts, and tool calls under protocol-scoped metadata across streaming and replay decoding, session journaling, restore, and request lowering, while keeping structured tool-call extras unchanged.
