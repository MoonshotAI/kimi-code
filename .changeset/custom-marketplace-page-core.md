---
"@moonshot-ai/agent-core-v2": patch
---

Accept an optional `page` slot reference on `marketplaces` manifest entries, recognize `ctx.ui.registerMarketplacePage` and `ctx.plugins.exportPackage` under the `plugins:manage` scope in static plugin validation, and add sanitized `.zip` archive export for installed plugin directories (capped at 20 MB while excluding `.git`, `node_modules`, `.DS_Store`, `.env` files except `.env.example`, out-of-root symlinks, and user plugin data).
