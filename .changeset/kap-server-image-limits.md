---
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
---

Prompt image compression reads `[image] max_edge_px` live from engine configuration on every prompt instead of relying on process-wide state set when an agent starts.
