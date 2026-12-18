---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Record the end time of the last completed turn and skip prompt prediction when the source turn ended more than 15 minutes ago or the session is not loaded in memory.
