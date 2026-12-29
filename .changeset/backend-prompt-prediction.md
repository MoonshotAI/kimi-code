---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"@moonshot-ai/agent-core-v2": patch
---

Trigger prompt predictions in the backend once a turn has truly ended and share the result across every open client, fixing suggestions that stopped appearing after `/clear`, `/undo`, compaction, or forking and that only showed up on whichever client asked first.
