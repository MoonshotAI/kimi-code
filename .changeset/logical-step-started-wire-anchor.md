---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
---

Anchor wire step records to logical core step.started events, stop writing synthetic error step closures for retried LLM attempts, and keep reminder messages ordered before assistant content when replaying a step.
