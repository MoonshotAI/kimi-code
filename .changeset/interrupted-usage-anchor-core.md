---
'@moonshot-ai/core': patch
---

Anchor fallback request token estimation on the latest assistant usage and estimate only the messages after it, so interrupted or partial responses no longer re-estimate the entire conversation history.
