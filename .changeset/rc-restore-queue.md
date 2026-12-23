---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Limit concurrent history reads in CLI Web and Remote Control with `rc_cold_history` enabled. Read retired journal records in bounded blocks and release parsed events during replay.
