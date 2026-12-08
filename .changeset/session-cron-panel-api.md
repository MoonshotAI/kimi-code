---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

Register the `session_cron_panel` experimental flag, emit change notifications from the session cron service, and expose session cron list and delete endpoints that reuse live sessions in memory and read or append cold session wire logs without resuming them. Bump the host API level from 1 to 2 so remote SSH hosts running an older release are rejected at bootstrap with an outdated-host error until `kimi upgrade` is run on the host.
