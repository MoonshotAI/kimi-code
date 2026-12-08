---
'@moonshot-ai/agent-core-v2': patch
---

Construct each agent loop once from the restored session snapshot, expose startup as a one-shot readiness barrier with an unordered pre-start barrier for domains to finish startup work before queued prompts run, and move initial tool baseline selection into the tool activation layer.
