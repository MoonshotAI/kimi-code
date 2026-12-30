---
"@moonshot-ai/kap-server": patch
---

Add `GET /api/v1/plugins/{plugin_id}/package` to export an installed plugin code directory as a sanitized `.zip` archive, expose `marketplaces[].page` on plugin UI manifests, and add `ctx.ui.registerMarketplacePage` and `ctx.plugins.exportPackage` to the sandbox bridge runtime.
