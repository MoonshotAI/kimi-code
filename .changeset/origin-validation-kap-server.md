---
"@moonshot-ai/kap-server": patch
---

Reject `Origin: null`, malformed `Origin` headers, and non-HTTP(S) loopback origins in HTTP CORS and WebSocket upgrade checks while still accepting explicitly configured custom-scheme origins.
