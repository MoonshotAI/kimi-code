---
'@moonshot-ai/core': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Buffer pending Google GenAI streaming `functionCall` entries by ID/part index so unnamed continuation fragments merge arguments and provider IDs without coercing malformed non-object arguments or flushing on `FINISH_REASON_UNSPECIFIED`.
