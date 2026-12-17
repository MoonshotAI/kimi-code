---
"@moonshot-ai/acp-server": patch
---

Emit `compaction_update` lifecycle events when the client advertises `session.compaction` while keeping text updates for other clients, and push `config_option_update` when the session model or thinking level changes outside ACP.
