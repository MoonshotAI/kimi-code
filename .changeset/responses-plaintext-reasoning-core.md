---
"@moonshot-ai/core": patch
---

Decode plaintext `response.reasoning_text.delta` events and `reasoning` item `content` in OpenAI Responses streams and non-streaming replays, and include `reasoning_text` content when lowering reasoning history.
