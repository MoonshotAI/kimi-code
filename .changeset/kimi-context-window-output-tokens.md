---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Default the Kimi provider's output token limit to the model's context window and let the backend clamp it to the remaining context, instead of reducing it by estimated used tokens on the client.
