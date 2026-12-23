---
"@moonshot-ai/kimi-code": patch
---

Add non-streaming LLM request support via `[model_overrides] stream = false` or `KIMI_CODE_MODEL_STREAM=false`, converting complete responses from OpenAI, Anthropic, OpenAI Responses, and Google GenAI into the same event stream as streaming requests.
