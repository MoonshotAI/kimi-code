---
"@moonshot-ai/kap-server": patch
---

`PUT /api/v1/providers/{provider_id}` stores a changed `display_name` for a model the provider already has in that model's `overrides`, so provider model refreshes keep it; an omitted `display_name` clears the model's name.
