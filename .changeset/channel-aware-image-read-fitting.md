---
'@moonshot-ai/agent-core-v2': patch
---

Store lossless originals on default media reads and fit them once at request time per delivery channel: inline requests compress to `[image] read_byte_budget` (raised from 256 KB to 500 KB; set `read_byte_budget = 262144` to restore the previous cap) and omit images that still exceed the budget after compression, while file-upload requests are no longer capped by `read_byte_budget` and only downscale images above `[image] max_edge_px`, caching fitted outputs in session-scoped blob storage with cancellation propagation.
