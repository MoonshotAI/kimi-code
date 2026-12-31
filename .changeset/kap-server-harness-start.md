---
"@moonshot-ai/kap-server": patch
---

The server now starts the engine through the engine package's in-process entry instead of assembling it itself. Start-up order, start-up warnings and shutdown are unchanged.
