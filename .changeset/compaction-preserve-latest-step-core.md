---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/core": patch
---

Preserve the latest closed step, tool results, required tool declarations and pending input across compaction while projecting stale signatures and dynamic tool schemas at request time. Exclude the latest step from the summary request when it can be kept verbatim. Count retained reasoning in context estimates and summarize ongoing signed Anthropic tool steps. OpenAI Responses keeps plaintext `reasoning_text` and omits summary-only items without `encrypted_content`.
