---
'@moonshot-ai/agent-core-v2': patch
---

Add `collectLoopRequestSnapshots`, which rebuilds each recorded LLM request of an agent from its wire records: the messages sent, the tool list from the request's tools snapshot, the bound system prompt, the step end usage, timing, model, and request ID, the reply, and the final error. It applies undo and folds context with the same logic as session restore.
