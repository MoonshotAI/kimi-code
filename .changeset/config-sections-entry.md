---
'@moonshot-ai/agent-core-v2': patch
---

Add a subpath entry that registers every built-in config section without loading the rest of the engine, so a config file can be validated against all sections without the engine. The subagent config section now imports the provider catalog service only as a type, so loading it no longer evaluates the provider catalog; the root entry still evaluates its modules and registers config sections in the same order as before.
