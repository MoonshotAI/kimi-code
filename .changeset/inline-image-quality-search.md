---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
---

Binary-search JPEG quality at full resolution and flatten transparency onto white before downscaling over-budget images, encode opaque PNG candidates without an alpha channel, apply each provider's declared inline byte budget during default and prompt image compression, propagate abort signals through image compression and cropping, and report the selected JPEG quality in compression telemetry.
