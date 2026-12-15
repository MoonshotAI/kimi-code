---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Store lossless original images from every session entry point (media reads including native-resolution `region` crops, pasted and attached prompt images, MCP tool results, localized remote images, and hydrated blobs) and perform all image fitting—including inline `data:` image fallbacks and resends—at request time per delivery channel; `?budget=original` opts `full_resolution` reads out of fitting while enforcing `max(provider inline ceiling, read_byte_budget)` at request time instead of failing the tool call (legacy `?budget=read` and bare `kimi-file://` references use the default per-channel fitting), undecodable or non-recodable images skip compression and fall back to the provider inline byte ceiling regardless of `read_byte_budget`, KAP `/prompts` returns image attachments as `session_media` references without an added compression-caption part, `/skills/{name}:activate` stores attachment originals in session media while keeping its existing response shape, and the separate `media-originals` cache and its internal SDK lite re-exports are removed.
