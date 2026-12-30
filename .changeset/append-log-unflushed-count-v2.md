---
"@moonshot-ai/agent-core-v2": patch
---

Expose the count of records still pending in the append log and dropped on close by scope prefix so callers can detect when session journals were not fully saved.
