---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Store lossless original images from every session entry point (media reads including native-resolution `region` crops, pasted and attached prompt images, MCP tool results, localized remote images, and hydrated blobs) and perform all image fitting—including inline `data:` image fallbacks and resends—at request time per delivery channel; `?budget=original` opts `full_resolution` reads out of fitting while still enforcing the provider inline byte ceiling at request time (legacy `?budget=read` and bare `kimi-file://` references use the default per-channel fitting), undecodable images fall back to the provider inline byte ceiling instead of the read budget, and the separate `media-originals` cache and its internal SDK lite re-exports are removed.
