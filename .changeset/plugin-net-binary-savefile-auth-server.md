---
"@moonshot-ai/kap-server": patch
---

Support lossless `body_base64` binary request and response payloads up to 25 MB on `POST /api/v1/plugins/{plugin_id}/net:fetch`, propagate `AbortSignal` cancellation and direct external `http(s):` proxying in the sandbox bridge runtime, add `ctx.ui.saveFile`, composer image attachment serialization, and `POST /api/v1/plugins/{plugin_id}/auth:begin|complete|cancel` one-shot `127.0.0.1` loopback OAuth callback endpoints.
