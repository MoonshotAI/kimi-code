---
"@moonshot-ai/agent-core-v2": patch
---

Back off automatic goal continuations after consecutive goal turns complete without executing any tools, reset the backoff on tool activity or non-continuation turns, and invalidate pending delayed continuations whenever the goal leaves the active lifecycle.
