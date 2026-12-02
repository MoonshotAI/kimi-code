---
'@moonshot-ai/agent-core-v2': minor
---

Add an experimental `read_media_merged` flag (off by default) that reads images and videos directly through `Read`, rewrites `Read` to its merged schema and hides `ReadMediaFile` on outgoing requests when `ReadMediaFile` is active under tool policy, keeps `ReadMediaFile` executable for existing sessions, and hides `Read` media results when the model lacks media input capabilities.
