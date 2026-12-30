---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"kimi-code-app": patch
---

Tower Project chats no longer show up as ordinary sessions in a folder's recent sessions, the `@` session picker, the session manager or the tray's recent sessions, and a plugin that sends a prompt without naming a session no longer picks one, and the manager's totals and bulk actions leave them out. `GET /api/v1/sessions` takes an optional `exclude_project_chats` flag for this. `kimi web` no longer shows Tower Projects; the desktop app and the phone through Remote Control of it keep them.
