---
'@moonshot-ai/agent-core-v2': patch
---

Omit older videos before sending when total video duration in a request exceeds the provider's declared limit, preserving local paths and split guidance so the model can read shorter clips.
