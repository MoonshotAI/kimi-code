---
"@moonshot-ai/agent-core-v2": patch
---

Try the JPEG quality ladder at the current resolution before downscaling over-budget opaque PNG and WebP images, downscale in 0.75x steps from the size-capped image down to 256px instead of the fixed fallback edges, fall back to JPEG from the capped resolution once lossless PNG no longer fits a transparent image, and encode opaque PNG candidates without an alpha channel. Default media reads re-encoded at their original resolution now tell the model so instead of reporting a downsample, and the image compression telemetry event reports the chosen JPEG quality.
