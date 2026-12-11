---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Record the start time of the active context compaction task and expose it as the optional `compacting_started_at` field in KAP agent state frames, subscribe snapshots, and session profile responses.
