---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
---

Deduplicate simultaneous reasoning string fields (such as `reasoning_content` and `reasoning`) in the OpenAI protocol decoder so thinking text is not stored or billed twice.
