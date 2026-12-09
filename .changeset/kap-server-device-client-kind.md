---
"@moonshot-ai/kap-server": patch
---

Requests forwarded to a device no longer carry this server's client kind, and pushes to sockets opened through the SSH device bridge go through the same visibility filter as other sockets, so a device lists sessions and workspaces the way its own clients see them.
