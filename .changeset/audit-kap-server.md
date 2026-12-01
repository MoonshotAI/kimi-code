---
"@moonshot-ai/kimi-code": patch
---

A page on a look-alike loopback hostname such as `127.0.0.1.example.com` can no longer read responses from the local server, and an SSH host whose bootstrap never answers now fails with a connection timeout instead of leaving that host stuck connecting forever.
