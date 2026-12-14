---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'kimi-code': patch
---

Upload agent-read images without shrinking them to `[image] read_byte_budget` (uploads grow larger and `[image] read_byte_budget` now applies only to inline delivery; `[image] max_edge_px` still caps resolution) and raise the default inline read cap from 256 KB to 500 KB (older inline images leave request history sooner; set `[image] read_byte_budget = 262144` to restore the previous cap).
