---
"@moonshot-ai/agent-core-v2": patch
---

Add a DI-free reader for the managed `update_channel` setting in `config.toml` and `config.d/*.toml`, and extract platform trust checks into a standalone module so startup preflights can resolve the update channel without initializing the engine container.
