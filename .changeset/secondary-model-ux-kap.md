---
"@moonshot-ai/kap-server": patch
---

`POST /api/v1/config` deletes `secondary_model` keys and pool entries sent as `null` and merges the rest, instead of only accepting `null` for the whole section, and states this in the endpoint description.
