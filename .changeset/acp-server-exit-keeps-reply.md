---
"@moonshot-ai/acp-server": patch
---

Close the open sessions before the server shuts down, so a reply that is still arriving is saved.
