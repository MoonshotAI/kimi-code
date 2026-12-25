---
"kimi-code-app": minor
---

Add `ctx.backend.call` for private local Node.js plugin backends, `ctx.providers.register / unregister` for dynamic in-memory model providers (`http`, `acp`, and streaming `backend` transports with `effortWireModels`), lossless binary `ctx.net.fetch` with `AbortSignal`, `ctx.ui.saveFile`, binary image composer references, side-by-side page and `keepAlive` panel views, `activationEvents`, sandbox `ctx.i18n.t` and `setTitle`, and read-only workspace file, Git status, and rich session state APIs for UI extensions (enabled by default on Canary and Preview builds, or via `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1` on Stable builds).
