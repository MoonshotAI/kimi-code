---
'@moonshot-ai/agent-core-v2': patch
---

Track pending Stop hook runs as part of agent loop settlement so waiting for the loop to settle or close includes slow Stop hooks and any continuation turn they request.
