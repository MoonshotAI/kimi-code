---
"@moonshot-ai/core": patch
---

Decode plaintext `response.reasoning_text.delta` events and `reasoning` item `content` in OpenAI Responses streams and non-streaming replays, and lower reasoning history back to its original `reasoning_text` content or `summary_text` summary field without duplicating text across both.
