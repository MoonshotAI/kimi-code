---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Fix follow-up requests failing with HTTP 400 after tool calls when using OpenAI-compatible providers that return model-specific metadata such as Gemini thought signatures.
