---
"@moonshot-ai/kap-server": patch
---

Report non-main agents that are unloaded from memory but still registered in the session as idle and keep their WebSocket subscriptions, reserving ended for agents closed and unregistered from the session.
