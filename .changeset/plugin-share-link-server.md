---
"@moonshot-ai/kap-server": patch
---

Return an optional `share_url` on `custom_marketplaces[].entries[]` from `GET /api/v1/plugins/marketplace`, read from a marketplace entry's `shareUrl` or `share_url` and kept only when it is an `http` or `https` URL without embedded credentials.
