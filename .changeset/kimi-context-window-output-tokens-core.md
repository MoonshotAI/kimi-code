---
'@moonshot-ai/core': patch
---

Default the Kimi provider's output token limit (`max_completion_tokens`, `max_output_tokens`, or `max_tokens`) to the model's context window across OpenAI, OpenAI Responses, and Anthropic protocols, and stop clamping explicit or compaction output budgets to the client's estimated remaining window. Before this, Kimi requests without an explicit output limit sent `max(1, contextWindow - estimatedUsedTokens)`, and explicit or compaction budgets were also reduced to `1` when estimated usage reached or exceeded the configured window. Explicit output limits are still sent as configured, `KIMI_MODEL_MAX_COMPLETION_TOKENS <= 0` still omits the field on OpenAI-compatible protocols, and non-Kimi protocols keep their existing remaining-window clamp.
