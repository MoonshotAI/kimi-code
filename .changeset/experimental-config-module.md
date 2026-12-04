---
"@moonshot-ai/agent-core-v2": patch
---

Define the `experimental` config section's schema and TOML mapping, the beta master switch config key and its environment variable name in a module that registers nothing, so they can be imported without registering the config section or the flag service. The root entry still exports them, and the section and the service register at the same point as before.
