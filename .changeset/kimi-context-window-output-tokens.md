---
"@moonshot-ai/core": patch
---

Default the Kimi provider's output token limit to the model's context window across OpenAI, OpenAI Responses, and Anthropic protocols instead of clamping it to the client's estimated remaining window, and classify empty or thinking-only responses that stop on length within 1000 tokens of the context window as non-retryable context overflow.
