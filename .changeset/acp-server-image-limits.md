---
"@moonshot-ai/acp-server": patch
---

ACP prompt image compression takes the `[image] max_edge_px` limit from the engine config on every prompt instead of relying on process-wide state set when an agent starts.
