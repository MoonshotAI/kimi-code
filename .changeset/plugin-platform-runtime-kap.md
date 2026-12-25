---
"@moonshot-ai/kap-server": minor
---

Add `POST /api/v1/plugins/{plugin_id}/backend:call` (`ctx.backend.call`) and dynamic plugin provider routes (`POST /api/v1/plugins/{plugin_id}/providers`, `DELETE /api/v1/plugins/{plugin_id}/providers/{provider_id}`, `ctx.providers.register / unregister`), binary `net:fetch` (`body_base64` up to 25 MB, `redirect: "manual"`, and abort cancellation), guarded read-only workspace routes (`workspace:list-files`, `workspace:read-text`, `workspace:git-status`), and multi-slot `keepAlive`, `ctx.ui.saveFile`, `ctx.i18n.t`, and `handle.setTitle` sandbox bridge support.
