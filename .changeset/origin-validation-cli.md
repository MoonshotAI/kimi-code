---
"@moonshot-ai/kimi-code": patch
---

Reject `Origin: null`, malformed `Origin` headers, and non-HTTP(S) loopback origins on `kimi web` HTTP CORS and WebSocket requests.
