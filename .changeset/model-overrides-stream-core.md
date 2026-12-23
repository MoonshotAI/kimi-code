---
"@moonshot-ai/agent-core-v2": patch
---

Wire the active model's `modelOverrides.stream` setting and `KIMI_CODE_MODEL_STREAM` environment variable into the shared LLM requester's `protocol.stream` binding so non-streaming requests replay through the same decoder across OpenAI, Anthropic, OpenAI Responses, and Google GenAI, while merging env overrides field-by-field and stripping only env-bound fields on write-back.
