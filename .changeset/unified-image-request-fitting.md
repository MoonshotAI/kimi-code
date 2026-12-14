---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Store lossless original images from every session entry point (media reads, pasted and attached prompt images, MCP tool results, localized remote images, and hydrated blobs) and fit bare `kimi-file://` image references once per delivery channel at request time; `?budget=original` opts `full_resolution` and `region` reads out of fitting (legacy `?budget=read` URLs keep the default fitting behavior), undecodable images fall back to the provider inline byte ceiling instead of the read budget, and the separate `media-originals` cache and its internal SDK lite re-exports are removed.
