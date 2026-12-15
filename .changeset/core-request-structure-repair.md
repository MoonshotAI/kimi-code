---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Move request message structure cleanup, tool-call pairing, interrupted tool-result synthesis, and strict structure recovery into the core LLM policy layer, reporting repairs through core notices without emitting new client-facing events.
