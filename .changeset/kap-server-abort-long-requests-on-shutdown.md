---
"@moonshot-ai/kap-server": patch
---

Abort in-flight long-lived HTTP requests — including MCP OAuth completion, MCP entry probes, session waits, prompt predictions, session takeovers, legacy prompt waits, session exports, suggest streams, feedback uploads, plugin backend or network calls, and host proxy requests — when the server begins closing, terminating open requests promptly with an error envelope, cancelled result, or ended stream instead of blocking shutdown.
