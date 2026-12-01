---
"@moonshot-ai/kimi-code": patch
---

Fix four service-layer faults: an ACP terminal no longer stops forwarding output once the client hits its 4 MiB output cap (and no longer leaves its poll timer running when the terminal exits abnormally), reloading an ACP session waits for the engine's interaction event instead of polling, a telemetry post releases its response body instead of holding the socket, and enabling Remote Control now reports a failed start instead of hanging.
