---
"@moonshot-ai/kimi-code": patch
---

`kimi vis` now requires an auth token when its bind host only looks like loopback (for example `127.0.0.1.example.com`), and rejects a malformed task-output `offset` or `limit` instead of paging from a different position. The standalone vis server also reports an invalid `PORT` instead of silently binding a different port.
