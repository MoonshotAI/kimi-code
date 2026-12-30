---
"kimi-code-app": patch
---

Add a mute toggle button to the built-in browser toolbar, and let UI extensions (`ui_plugins`) connect to dynamic loopback ports (`http://127.0.0.1:*`, `http://localhost:*`) and open or reuse built-in browser tabs via `ctx.ui.openBrowser` with user-confirmed audio, forced background mute, and per-plugin tab caps.
