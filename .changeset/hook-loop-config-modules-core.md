---
"@moonshot-ai/agent-core-v2": patch
---

Move the hooks and loop control config schemas and their TOML conversions into modules without import side effects, so the SDK and the legacy migration reuse them without registering the config sections. The package root still exports the hook schema.
