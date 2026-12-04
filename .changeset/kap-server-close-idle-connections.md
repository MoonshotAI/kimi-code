---
"@moonshot-ai/kap-server": patch
---

When the server closes, disconnect HTTP connections that have no request in progress, including ones a client opened but never sent a request on, and answer requests still in progress with `Connection: close`, so closing no longer waits for clients to drop those connections.
