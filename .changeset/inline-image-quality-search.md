---
'@moonshot-ai/agent-core-v2': patch
---

Raise the default per-image byte budget for model-initiated image reads from 256 KB to 500 KB, and over budget try JPEG quality 90 and then search lower qualities at the same size before downscaling, for every compression entry point. Transparent images that no longer fit as PNG are flattened onto white and re-encoded as JPEG at full resolution, instead of being shrunk to stay PNG or turning their transparent areas black. On providers without image upload, a conversation now holds about half as many read images before the per-request media budget drops older ones; set `[image] read_byte_budget = 262144` to restore the previous budget.
