---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

Add live session cron list and delete endpoints over KAP, emit change notifications from the session cron service, and push cron job updates to subscribed clients via WebSocket. Bump the host API level from 2 to 3 so remote SSH hosts running an older release are rejected at bootstrap until `kimi upgrade` is run.
