---
"@moonshot-ai/kap-server": patch
---

Resolve the session index mirror, MCP OAuth and append-log services when the server starts rather than partway through closing, so closing still drains them and finishes when the host has already disposed the engine.
