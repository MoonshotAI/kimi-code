---
"@moonshot-ai/agent-core-v2": patch
---

Stop recovering from a context overflow after three compactions in a row, as the limit intends, instead of compacting without end.
