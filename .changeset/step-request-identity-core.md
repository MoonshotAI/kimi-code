---
"@moonshot-ai/agent-core-v2": patch
---

Record the provider, model, configured model alias, and request ID of the request that produced each step on its step end wire record. Retries keep the values of the last attempt, and compaction or prediction requests made during the step do not overwrite them.
