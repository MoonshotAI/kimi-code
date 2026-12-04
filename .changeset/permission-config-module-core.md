---
"@moonshot-ai/agent-core-v2": patch
---

Move the permission config schema and its TOML conversion into a module without import side effects, so the SDK reads and writes the permission section with the same code as the engine.
