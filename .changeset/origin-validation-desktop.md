---
"kimi-code-app": patch
---

Reject `Origin: null`, malformed `Origin` headers, and non-HTTP(S) loopback origins on embedded local server HTTP CORS and WebSocket requests.
