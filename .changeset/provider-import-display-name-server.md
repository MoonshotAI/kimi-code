---
"@moonshot-ai/kap-server": patch
---

`POST /api/v1/providers:import_catalog` accepts an optional `display_name`: an omitted one keeps the name an existing provider has, and an empty one clears it.
