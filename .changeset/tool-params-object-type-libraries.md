---
'@moonshot-ai/agent-core-v2': patch
---

Normalize tool parameter schemas at registration by adding a missing top-level `type: 'object'` and empty `properties` when absent, so external tools with empty or untyped parameter schemas no longer fail strict provider validation.
