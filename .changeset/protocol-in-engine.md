---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

The KAP protocol schemas now live in the engine package and are exported from its `protocol` entry. The server package re-exports them from the same paths as before, so existing imports keep working.
