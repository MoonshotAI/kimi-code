---
"@moonshot-ai/kap-server": patch
---

Disconnect API WebSocket clients at the start of server shutdown, so closing the server no longer waits for them to leave first. Proxied remote-host WebSockets are still closed after the HTTP server stops.
