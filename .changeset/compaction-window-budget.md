---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Report the available input budget for Responses retries, remove the extra 2% margin and step down the fallback ratio across retries when the provider reports overflow without a budget.
