---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Preserve unknown OpenAI Chat Completions extension fields on assistant content parts and tool calls under a normalized base-URL-and-model passthrough key, replaying them only to the matching endpoint and model across streaming deltas, journal persistence, and session restore while keeping structured tool-call extras unchanged.
