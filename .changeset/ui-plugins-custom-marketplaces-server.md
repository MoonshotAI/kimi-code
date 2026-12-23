---
"@moonshot-ai/kap-server": patch
---

Return `custom_marketplaces` from `GET /api/v1/plugins/marketplace` (with an optional `locale` query) for enabled plugins whose `plugins:manage` scope is approved, fetching each declared index with a 5 second timeout and 2 MB limit, keeping only remote install sources, and reporting per-source errors without failing the catalog.
