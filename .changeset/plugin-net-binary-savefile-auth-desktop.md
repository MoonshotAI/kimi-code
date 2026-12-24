---
"kimi-code-app": patch
---

Support lossless binary plugin `fetch` responses up to 25 MB with `AbortSignal` cancellation, native file saving via `ctx.ui.saveFile`, composer image attachments in `ctx.composer.insertReference`, and external OAuth sign-in callbacks via `ctx.auth.startExternalFlow` when the `ui_plugins` experimental flag is enabled.
