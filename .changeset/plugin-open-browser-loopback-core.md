---
"@moonshot-ai/agent-core-v2": patch
---

Allow loopback dynamic port wildcards (`http(s)://127.0.0.1:*` and `http(s)://localhost:*`) in plugin `permissions.network` manifests while rejecting `:*` on non-loopback hosts, keeping `script-src` untouched, and blocking host loopback ports during network checks.
