---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Notify the loop profile adapter when an agent profile is bound, so a model switch on an unbound session reaches the next request instead of leaving the loop's request state at the previous binding.
