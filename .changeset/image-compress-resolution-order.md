---
"@moonshot-ai/agent-core-v2": patch
---

Try the JPEG quality ladder at the current resolution before downscaling over-budget opaque PNG and WebP images, replace the fixed fallback edge ladder with progressive 0.75x downscaling down to 256px, and keep trying lossless PNG while downscaling transparent images around the 1000px floor so their alpha channel is preserved.
