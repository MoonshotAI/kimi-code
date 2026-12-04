---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Define the permission rule schema once in the engine, in a module that does not register a config section on import, and validate config.toml permission rules in the SDK with it instead of a local copy. Accepted values, defaults and validation messages are unchanged.
