---
'@moonshot-ai/agent-core-v2': patch
---

Limit full-resolution image reads by the 3.75 MB per-image limit, or by `[image] read_byte_budget` when that is configured higher, instead of by the read budget alone (256 KB by default). Default reads still compress to the read budget, and images over the limit still fail with the same error.
