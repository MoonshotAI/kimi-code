---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-account": patch
"@moonshot-ai/kimi-code-product": patch
---

Load the `auto_review` named client configuration for managed Kimi Code sessions and resolve the Auto Review model, thinking effort, and timeout as `[auto_review]` over the cloud defaults over the main model. Cloud defaults apply only when the main model is a managed Kimi Code model, are fetched once per review before a concurrency slot is taken, and fall back silently to the main model when the configuration is unavailable or names a model that is missing locally, does not support the named effort, or is blocked by managed policy. Like the default lowest effort, a cloud effort ignores `[thinking]` and `KIMI_MODEL_THINKING_EFFORT`. `[auto_review].timeout_ms` no longer defaults in the schema; the 30000 ms fallback applies at review time. The named client configuration client moves to `@moonshot-ai/kimi-code-account` and stays re-exported from `@moonshot-ai/kimi-code-product`.
