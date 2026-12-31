---
"@moonshot-ai/agent-core-v2": patch
---

Compress over-budget images faster by encoding JPEG probes directly on a reused bitmap and accepting near-budget JPEG qualities in a bounded pass before exact search, and skip lossless PNG probes when a compressed input PNG's size estimate far exceeds the byte budget. Lossless PNG output tries default zlib strategy at level 6 with Paeth filtering before Z_RLE at level 9 so more images stay lossless; a near-budget JPEG may use a slightly different quality within the byte budget.
