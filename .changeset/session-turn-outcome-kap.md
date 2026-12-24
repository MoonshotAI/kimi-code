---
"@moonshot-ai/kap-server": patch
---

Clear `last_turn_outcome` when the turn it describes is undone, and keep it when a session is reopened after a hook blocked its latest prompt.
