---
"@moonshot-ai/kap-server": patch
---

Expose `interface_locales` on plugin summary responses, accept `mode=page` on the sandbox host HTML endpoint, forward dynamic plugin tool `title` and `title_template` fields over WebSocket registrations, and add per-view DOM slots, `ctx.i18n`, `ctx.storage.onChange`, `ctx.ui.openPanel(id, params)`, in-place `setTitle`, idempotent handshake retries, and default non-interactive RPC timeouts in the sandbox bridge runtime.
