---
"@moonshot-ai/core": patch
---

Route non-Chat-Completions reasoning provenance keys such as `reasoning_text` from OpenAI Responses history to the resolved target Chat Completions reasoning field instead of emitting unknown top-level keys and omitting the target field.
