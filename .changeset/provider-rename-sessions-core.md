---
"@moonshot-ai/agent-core-v2": patch
---

Add an optional `display_name` to provider config, and return it as `display_name` on provider catalog items. Importing a models.dev catalog entry accepts a display name; a re-import without one keeps the display name the user set, and an import now fails instead of overwriting a model alias key that belongs to another provider. Logging in again keeps a display name the user set on the managed provider. A model whose provider is not configured now counts as a missing configured model, and its error carries the model and provider names.
