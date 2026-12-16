---
"@moonshot-ai/kap-server": patch
---

Add optional `support_efforts`, `off_effort`, and `max_output_size` to models listed by `GET /api/v1/catalog/providers` and `GET /api/v1/catalog/providers/{catalog_id}`, and accept an optional `off_effort` per model in `POST /api/v1/providers` and `PUT /api/v1/providers/{provider_id}`; a replace that omits it keeps the stored value.
