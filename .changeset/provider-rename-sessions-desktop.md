---
"kimi-code-app": patch
---

Renaming a model provider in settings now changes only its display name, so the sessions that use its models keep working and no main process error appears; its key in config.toml and its model aliases stay the same. Saving a provider in settings no longer clears a model's protocol or output limit set in config.toml. When you add a provider, its name can contain any characters, and the ID used in config.toml is generated from the name or the catalog entry; you can change the ID before saving, and the provider page shows it afterwards. A model name you change in settings is now kept when the provider's model list is refreshed.
