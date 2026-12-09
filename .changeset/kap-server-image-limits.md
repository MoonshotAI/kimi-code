---
"@moonshot-ai/kap-server": patch
---

Prompt image compression takes the `[image] max_edge_px` limit from the engine config on every prompt instead of relying on process-wide state set when an agent starts.
