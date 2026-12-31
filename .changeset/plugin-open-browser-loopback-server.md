---
"@moonshot-ai/kap-server": patch
---

Expose `ctx.ui.openBrowser(url, options?)` in the plugin sandbox bridge and block host loopback ports (including redirects) when proxying plugin outbound network requests.
