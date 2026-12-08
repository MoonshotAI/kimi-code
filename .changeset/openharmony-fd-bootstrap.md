---
"@moonshot-ai/agent-core-v2": patch
---

Support bootstrapping fd on OpenHarmony arm64 for local and remote environments by downloading the pinned OpenHarmony archive from the regional CDN, verifying its SHA-256, extracting it in pure JavaScript, and embedding an OpenHarmony self-signature block into the ELF binary. Unsigned cached or PATH fd ELF binaries on OpenHarmony are self-signed into the shared bin directory, and in-flight OpenHarmony downloads stay alive in the background across suggestion cancellations while pending suggestions use the existing ripgrep or Node fallback.
